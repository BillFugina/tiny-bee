import { inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { LatLng, TravelTimeProvider } from '../domain/index.js'
import { createDb, type Db } from '../server/db/client.js'
import { travelTime } from '../server/db/schema.js'
import { cachedTravelTimes, pointKey } from '../server/routing/cache.js'
import { geoapifyTravelTimes } from '../server/routing/geoapify.js'

const raleigh = { lat: 35.7796, lng: -78.6382 }
const durham = { lat: 35.994, lng: -78.8986 }
const cary = { lat: 35.7915, lng: -78.7811 }

type Body = { mode: string; sources: { location: [number, number] }[]; targets: { location: [number, number] }[] }

/** A fake Geoapify that answers each cell with (source index + 1) x 60 + target index seconds. */
function fakeGeoapify(override?: (body: Body) => unknown) {
  const calls: Body[] = []
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body
    calls.push(body)
    const answer = override?.(body) ?? {
      sources_to_targets: body.sources.map((_, i) =>
        body.targets.map((__, j) => ({ distance: 1000, time: (i + 1) * 60 + j, source_index: i, target_index: j })),
      ),
    }
    return Response.json(answer)
  })
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch }
}

describe('geoapify route matrix', () => {
  it('sends [lng, lat] for driving and turns seconds into minutes', async () => {
    const { calls, fetchImpl } = fakeGeoapify()
    const provider = geoapifyTravelTimes('key', { fetchImpl })
    const matrix = await provider.matrix([raleigh, durham], [cary])

    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      mode: 'drive',
      sources: [{ location: [raleigh.lng, raleigh.lat] }, { location: [durham.lng, durham.lat] }],
      targets: [{ location: [cary.lng, cary.lat] }],
    })
    expect(matrix).toEqual([[1], [2]])
  })

  it('passes the key as a query parameter, not in the body', async () => {
    const { fetchImpl } = fakeGeoapify()
    await geoapifyTravelTimes('se cret', { fetchImpl }).matrix([raleigh], [cary])
    const url = String(vi.mocked(fetchImpl).mock.calls[0]![0])
    expect(url).toBe('https://api.geoapify.com/v1/routematrix?apiKey=se%20cret')
  })

  it('keeps no-route cells as null', async () => {
    const { fetchImpl } = fakeGeoapify(() => ({
      sources_to_targets: [[{ distance: null, time: null, source_index: 0, target_index: 0 }]],
    }))
    expect(await geoapifyTravelTimes('key', { fetchImpl }).matrix([raleigh], [cary])).toEqual([[null]])
  })

  it('splits a big matrix into calls under the cell cap and stitches it back', async () => {
    const { calls, fetchImpl } = fakeGeoapify()
    const provider = geoapifyTravelTimes('key', { fetchImpl, maxCells: 4 })
    const origins: LatLng[] = [raleigh, durham]
    const destinations: LatLng[] = [cary, raleigh, durham, cary, raleigh]
    const matrix = await provider.matrix(origins, destinations)

    for (const call of calls) expect(call.sources.length * call.targets.length).toBeLessThanOrEqual(4)
    expect(calls).toHaveLength(3)
    // Each chunk restarts target numbering, so columns are 0,1 | 0,1 | 0.
    expect(matrix).toEqual([
      [1, 61 / 60, 1, 61 / 60, 1],
      [2, 121 / 60, 2, 121 / 60, 2],
    ])
  })

  it('throws on an error status or an unexpected shape, so the caller can fall back', async () => {
    const failing = vi.fn(async () => new Response('quota', { status: 429 })) as unknown as typeof fetch
    await expect(geoapifyTravelTimes('key', { fetchImpl: failing }).matrix([raleigh], [cary])).rejects.toThrow('429')

    const { fetchImpl } = fakeGeoapify(() => ({ sources_to_targets: [] }))
    await expect(geoapifyTravelTimes('key', { fetchImpl }).matrix([raleigh], [cary])).rejects.toThrow(
      'unexpected shape',
    )
  })
})

/** A provider that counts the trips it was asked to price. */
function countingProvider() {
  const asked: { origins: LatLng[]; destinations: LatLng[] }[] = []
  const provider: TravelTimeProvider = {
    async matrix(origins, destinations) {
      asked.push({ origins: [...origins], destinations: [...destinations] })
      return origins.map((o) => destinations.map((d) => Math.abs(o.lat - d.lat) * 100 + Math.abs(o.lng - d.lng)))
    },
  }
  return { asked, provider }
}

const brokenDb = new Proxy({} as Db, {
  get() {
    throw new Error('database is down')
  },
})

describe('drive time cache without a database', () => {
  it('still answers from the provider when the table is unreachable', async () => {
    const { asked, provider } = countingProvider()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const matrix = await cachedTravelTimes(brokenDb, provider).matrix([raleigh], [cary, durham])
    errors.mockRestore()
    expect(asked).toHaveLength(1)
    expect(matrix[0]).toHaveLength(2)
  })
})

const url = process.env.DATABASE_URL
describe.skipIf(!url)('drive time cache against Postgres', () => {
  const db = url ? createDb(url) : brokenDb
  // Points unique to this run, so parallel runs and old rows don't interfere.
  const jitter = Math.random() / 100
  const a = { lat: 10 + jitter, lng: 20 }
  const b = { lat: 11 + jitter, lng: 21 }
  const c = { lat: 12 + jitter, lng: 22 }
  const d = { lat: 13 + jitter, lng: 23 }
  const keys = [a, b, c, d].map(pointKey)

  afterAll(async () => {
    await db.delete(travelTime).where(inArray(travelTime.origin, keys))
  })

  it('asks only for trips it has not priced, once each', async () => {
    const { asked, provider } = countingProvider()
    const cached = cachedTravelTimes(db, provider)

    const first = await cached.matrix([a, b], [c])
    expect(asked).toHaveLength(1)

    // The same trips again: nothing new to fetch, same answer.
    expect(await cached.matrix([a, b], [c])).toEqual(first)
    expect(asked).toHaveLength(1)

    // One new destination: only that column is fetched, and repeated points are sent once.
    const second = await cached.matrix([a, b, a], [c, d])
    expect(asked).toHaveLength(2)
    expect(asked[1]).toEqual({ origins: [a, b], destinations: [d] })
    expect(second[0]![0]).toBe(first[0]![0])
    expect(second[2]).toEqual(second[0])
  })

  it('refetches trips older than the cache window', async () => {
    const { asked, provider } = countingProvider()
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000)
    await cachedTravelTimes(db, provider, { now: () => later }).matrix([a], [c])
    expect(asked).toHaveLength(1)
  })

  it('remembers that there is no route', async () => {
    const noRoute: TravelTimeProvider = { matrix: async (o, ds) => o.map(() => ds.map(() => null)) }
    const { asked, provider } = countingProvider()
    expect(await cachedTravelTimes(db, noRoute).matrix([d], [a])).toEqual([[null]])
    expect(await cachedTravelTimes(db, provider).matrix([d], [a])).toEqual([[null]])
    expect(asked).toHaveLength(0)
  })
})
