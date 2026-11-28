import { and, gt, inArray, sql } from 'drizzle-orm'
import type { LatLng, TravelTimeMatrix, TravelTimeProvider } from '../../domain/index.js'
import type { Db } from '../db/client.js'
import { travelTime } from '../db/schema.js'

/** Drive times without traffic barely change, so a month is plenty fresh. */
export const CACHE_DAYS = 30

/** A point as a cache key: 5 decimals is about a metre, so the same town always matches. */
export function pointKey(p: LatLng): string {
  return `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`
}

export type CacheOptions = {
  maxAgeDays?: number
  now?: () => Date
}

/**
 * Wraps a routing provider with a table of trips already priced. Each call
 * reads what it can, asks the provider only for the rows and columns that are
 * missing or stale (one call, not one per trip), and saves what comes back.
 *
 * The cache is a saving, never a requirement: if the table can't be read or
 * written, the call still goes to the provider and the answer is the same.
 */
export function cachedTravelTimes(
  db: Db,
  provider: TravelTimeProvider,
  options: CacheOptions = {},
): TravelTimeProvider {
  const { maxAgeDays = CACHE_DAYS, now = () => new Date() } = options

  return {
    async matrix(origins, destinations) {
      if (origins.length === 0 || destinations.length === 0) return origins.map(() => [])
      const originKeys = origins.map(pointKey)
      const destinationKeys = destinations.map(pointKey)
      const known = new Map<string, number | null>()
      const pair = (o: string, d: string) => `${o}|${d}`

      try {
        const cutoff = new Date(now().getTime() - maxAgeDays * 24 * 60 * 60 * 1000)
        const rows = await db
          .select({ origin: travelTime.origin, destination: travelTime.destination, minutes: travelTime.minutes })
          .from(travelTime)
          .where(
            and(
              inArray(travelTime.origin, [...new Set(originKeys)]),
              inArray(travelTime.destination, [...new Set(destinationKeys)]),
              gt(travelTime.fetchedAt, cutoff),
            ),
          )
        for (const r of rows) known.set(pair(r.origin, r.destination), r.minutes)
      } catch (error) {
        console.error('[routing] could not read cached drive times:', error)
      }

      // The smallest rectangle that covers every missing trip, with each point once.
      const missingOrigins = new Map<string, LatLng>()
      const missingDestinations = new Map<string, LatLng>()
      for (const [i, o] of originKeys.entries()) {
        for (const [j, d] of destinationKeys.entries()) {
          if (!known.has(pair(o, d))) {
            missingOrigins.set(o, origins[i]!)
            missingDestinations.set(d, destinations[j]!)
          }
        }
      }

      if (missingOrigins.size > 0) {
        const fetchOrigins = [...missingOrigins.entries()]
        const fetchDestinations = [...missingDestinations.entries()]
        const fresh = await provider.matrix(
          fetchOrigins.map(([, p]) => p),
          fetchDestinations.map(([, p]) => p),
        )
        const values: { origin: string; destination: string; minutes: number | null; fetchedAt: Date }[] = []
        const fetchedAt = now()
        for (const [i, [o]] of fetchOrigins.entries()) {
          for (const [j, [d]] of fetchDestinations.entries()) {
            const m = fresh[i]?.[j]
            const minutes = typeof m === 'number' && Number.isFinite(m) && m >= 0 ? m : null
            known.set(pair(o, d), minutes)
            values.push({ origin: o, destination: d, minutes, fetchedAt })
          }
        }
        try {
          await db
            .insert(travelTime)
            .values(values)
            .onConflictDoUpdate({
              target: [travelTime.origin, travelTime.destination],
              set: { minutes: sql`excluded.minutes`, fetchedAt: sql`excluded.fetched_at` },
            })
        } catch (error) {
          console.error('[routing] could not save drive times:', error)
        }
      }

      const matrix: TravelTimeMatrix = originKeys.map((o) => destinationKeys.map((d) => known.get(pair(o, d)) ?? null))
      return matrix
    },
  }
}
