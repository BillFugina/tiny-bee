import { inArray } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { travelTime } from '../db/schema.js'
import { pointKey } from '../routing/cache.js'

/**
 * Drops cached drive times from a member's old exact start, so a removed
 * address doesn't linger as a point in the cache. Best effort: the cache isn't
 * linked to anyone, so a failure here only costs privacy hygiene, not data.
 */
export async function forgetCachedTrips(db: Db, old: { exactLat: number | null; exactLng: number | null } | undefined) {
  if (old?.exactLat == null || old.exactLng == null) return
  try {
    await db.delete(travelTime).where(inArray(travelTime.origin, [pointKey({ lat: old.exactLat, lng: old.exactLng })]))
  } catch (error) {
    console.error('[routing] could not clear cached drive times for a removed start:', error)
  }
}
