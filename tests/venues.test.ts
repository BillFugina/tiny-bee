import { randomUUID } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  distanceKm,
  fit,
  groupNeeds,
  NICE_BONUS_MINUTES,
  rankVenues,
  searchSpots,
  spacedPicks,
  type LatLng,
} from '../domain/index.js'
import { createDb, type Db } from '../server/db/client.js'
import { user } from '../server/db/schema.js'
import type { VenueTools } from '../server/places/configuredVenues.js'
import type { RatingLookup } from '../server/places/googleRatings.js'
import { createTownDirectory } from '../server/places/directory.js'
import { readVenueToken, signVenue, type SignedVenue } from '../server/places/venueToken.js'
import {
  categoryLabel,
  geoapifyVenueSearch,
  parseVenue,
  readableHours,
  readWebsite,
  type FoundVenue,
  type VenueSearch,
} from '../server/places/venues.js'
import { spreadAcrossAreas } from '../server/meetups/venues.js'
import { appRouter } from '../server/routers/index.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { fixtureTowns } from './fixtures/towns.js'

describe('venue needs', () => {
  it('fits only when every need is confirmed, and fails on any confirmed no', () => {
    expect(fit({ vegetarian: true }, ['vegetarian'])).toBe('yes')
    expect(fit({}, ['vegetarian'])).toBe('unknown')
    expect(fit({ vegetarian: true, wheelchair: false }, ['vegetarian', 'wheelchair'])).toBe('no')
    expect(fit({}, [])).toBe('yes')
  })

  it('drops places that miss a must-have, puts confirmed fits first and nudges nice-to-haves', () => {
    const needs = groupNeeds([
      { need: 'vegetarian', strength: 'must' },
      { need: 'outdoor_seating', strength: 'nice' },
    ])
    const ranked = rankVenues(
      [
        { id: 'unknown-close', facts: {}, score: 10 },
        { id: 'no-veg', facts: { vegetarian: false }, score: 5 },
        { id: 'veg', facts: { vegetarian: true }, score: 30 },
        { id: 'veg-patio', facts: { vegetarian: true, outdoor_seating: true }, score: 30 + NICE_BONUS_MINUTES - 1 },
      ],
      needs,
    )
    expect(ranked.map((v) => v.id)).toEqual(['veg-patio', 'veg', 'unknown-close'])
  })
})

describe('spreading venues across areas', () => {
  it('gives each area a fair share in ranked order, and passes unused shares on', () => {
    const ranked = [0, 0, 0, 0, 0, 1, 1, 2].map((from, i) => ({ from, i }))
    expect(spreadAcrossAreas(ranked, 6).map((v) => v.i)).toEqual([0, 1, 2, 5, 6, 7])
    const lopsided = [0, 0, 0, 0, 0, 1].map((from, i) => ({ from, i }))
    expect(spreadAcrossAreas(lopsided, 4).map((v) => v.i)).toEqual([0, 1, 2, 5])
    expect(spreadAcrossAreas([], 4)).toEqual([])
  })
})

describe('searching the whole town', () => {
  it('searches the center and a point each way, the same distance out', () => {
    const center = { lat: 35.8, lng: -78.8 }
    const spots = searchSpots(center, 5)
    expect(spots).toHaveLength(5)
    expect(spots[0]).toEqual(center)
    for (const spot of spots.slice(1)) expect(distanceKm(center, spot)).toBeCloseTo(5, 1)
  })

  it('keeps picks apart, and fills in with close ones when there are too few', () => {
    const at = (id: string, km: number) => ({ id, lat: 35, lng: -79 + km / 91.2 })
    const ranked = [at('a', 0), at('b', 0.2), at('c', 0.4), at('d', 3), at('e', 6)]
    expect(spacedPicks(ranked, 3, 1.5).map((p) => p.id)).toEqual(['a', 'd', 'e'])
    expect(spacedPicks(ranked, 4, 1.5).map((p) => p.id)).toEqual(['a', 'b', 'd', 'e'])
    // Points already taken elsewhere count too.
    expect(spacedPicks(ranked, 2, 1.5, [at('x', 3)]).map((p) => p.id)).toEqual(['a', 'e'])
    expect(spacedPicks(ranked, 0, 1.5)).toEqual([])
  })
})

describe('Geoapify places', () => {
  const feature = (properties: Record<string, unknown>) => ({ type: 'Feature', properties })

  it('reads names, addresses, kinds and food or access details, keeping missing as unknown', () => {
    const venue = parseVenue({
      name: ' Leaf & Ladle ',
      place_id: 'abc',
      lat: 35.1,
      lon: -79.6,
      address_line2: '1 Main St, Midway, NC',
      categories: ['catering', 'catering.restaurant', 'catering.restaurant.indian'],
      catering: { diet: { vegetarian: true } },
      datasource: { raw: { wheelchair: 'no', outdoor_seating: 'yes', website: 'leafandladle.example' } },
      opening_hours: 'Mo-Fr 11:00-22:00; Sa,Su 12:00-23:30',
    })
    expect(venue).toEqual({
      placeId: 'abc',
      name: 'Leaf & Ladle',
      address: '1 Main St, Midway, NC',
      lat: 35.1,
      lng: -79.6,
      category: 'Indian restaurant',
      facts: { vegetarian: true, wheelchair: false, outdoor_seating: true },
      website: 'https://leafandladle.example/',
      hours: 'Mon–Fri 11 AM–10 PM · Sat, Sun noon–11:30 PM',
    })
    expect(parseVenue({ place_id: 'x', lat: 1, lon: 1 })).toBeNull()
    expect(parseVenue({ name: 'No point', place_id: 'x' })).toBeNull()
    expect(categoryLabel(['entertainment', 'entertainment.bowling_alley'])).toBe('Bowling')
    expect(categoryLabel(['building'])).toBeNull()
  })

  it('keeps only plain web links and reads opening hours without adding to them', () => {
    expect(readWebsite('javascript:alert(1)')).toBeNull()
    expect(readWebsite('https://user:pw@example.com')).toBeNull()
    expect(readWebsite('mailto:a@example.com')).toBeNull()
    expect(readWebsite('localhost')).toBeNull()
    expect(readWebsite('http://example.com/menu')).toBe('http://example.com/menu')
    expect(readableHours('24/7')).toBe('Open 24 hours')
    expect(readableHours('Mo-Sa 06:00-24:00; Su off')).toBe('Mon–Sat 6 AM–midnight · Sun closed')
    expect(readableHours('sunrise-sunset')).toBe('sunrise–sunset')
    expect(readableHours(42)).toBeNull()
  })

  it('asks for the kinds and conditions in a circle, and trusts a condition only when it was the only one', async () => {
    const urls: URL[] = []
    const fetchImpl = (async (input: string) => {
      urls.push(new URL(input))
      return new Response(
        JSON.stringify({ features: [feature({ name: 'Green Fork', place_id: 'g', lat: 35, lon: -79.5 })] }),
      )
    }) as unknown as typeof fetch
    const search = geoapifyVenueSearch('test-key', { fetchImpl })
    const center = { lat: 35, lng: -79.5 }

    const one = await search.near({
      center,
      radiusKm: 8,
      categories: ['catering.restaurant'],
      conditions: ['vegetarian'],
      limit: 20,
    })
    expect(one[0]!.facts).toEqual({ vegetarian: true })
    expect(urls[0]!.searchParams.get('categories')).toBe('catering.restaurant')
    expect(urls[0]!.searchParams.get('conditions')).toBe('vegetarian')
    expect(urls[0]!.searchParams.get('filter')).toBe('circle:-79.5,35,8000')
    expect(urls[0]!.searchParams.get('limit')).toBe('20')

    const two = await search.near({
      center,
      radiusKm: 8,
      categories: ['catering.restaurant'],
      conditions: ['vegetarian', 'wheelchair.yes'],
      limit: 20,
    })
    expect(two[0]!.facts).toEqual({})

    await search.byName({ name: 'Green Fork', center, radiusKm: 15, limit: 6 })
    expect(urls[2]!.searchParams.get('name')).toBe('Green Fork')
  })

  it('paces calls to the per-second limit', async () => {
    let t = 0
    const started: number[] = []
    const fetchImpl = (async () => {
      started.push(t)
      return new Response(JSON.stringify({ features: [] }))
    }) as unknown as typeof fetch
    const search = geoapifyVenueSearch('test-key', {
      fetchImpl,
      perSecond: 2,
      now: () => t,
      sleep: async (ms) => {
        t += ms
      },
    })
    const center = { lat: 35, lng: -79.5 }
    await Promise.all(
      Array.from({ length: 5 }, () =>
        search.near({ center, radiusKm: 1, categories: ['catering.cafe'], conditions: [], limit: 20 }),
      ),
    )
    expect(started).toEqual([0, 0, 1050, 1050, 2100])
  })

  it('throws on an error status without echoing the key', async () => {
    const fetchImpl = (async () => new Response('apiKey=test-key bad', { status: 401 })) as unknown as typeof fetch
    const search = geoapifyVenueSearch('test-key', { fetchImpl })
    const failed = search.byName({ name: 'x', center: { lat: 0, lng: 0 }, radiusKm: 1, limit: 1 })
    await expect(failed).rejects.toThrow('Geoapify places answered 401')
    await expect(failed).rejects.not.toThrow(/test-key/)
  })
})

describe('venue tokens', () => {
  const venue: SignedVenue = {
    meetupId: 'm1',
    placeId: 'p1',
    name: 'Green Fork',
    address: null,
    category: 'Restaurant',
    lat: 35,
    lng: -79.5,
    townId: 2,
    facts: { vegetarian: true },
  }

  it('round-trips for the same meetup within a day', () => {
    const token = signVenue('secret', venue, 1000)
    expect(readVenueToken('secret', token, 'm1', 2000)).toEqual(venue)
  })

  it('refuses a changed body, another meetup, another key or an old token', () => {
    const token = signVenue('secret', venue, 1000)
    const [body, mac] = token.split('.')
    const forged = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(body!, 'base64url').toString()),
        facts: { vegetarian: true, wheelchair: true },
      }),
    ).toString('base64url')
    expect(readVenueToken('secret', `${forged}.${mac}`, 'm1', 2000)).toBeNull()
    expect(readVenueToken('secret', token, 'm2', 2000)).toBeNull()
    expect(readVenueToken('other', token, 'm1', 2000)).toBeNull()
    expect(readVenueToken('secret', token, 'm1', 1000 + 25 * 60 * 60 * 1000)).toBeNull()
    expect(readVenueToken('secret', 'nonsense', 'm1', 2000)).toBeNull()
  })
})

const createCaller = createCallerFactory(appRouter)
const towns = createTownDirectory(fixtureTowns)
const url = process.env.DATABASE_URL

/** Two places in each town searched: one confirmed vegetarian, one confirmed not. */
function fakeSearch(calls: { conditions: readonly string[] }[]): VenueSearch {
  const near = (center: LatLng, id: string, facts: FoundVenue['facts']): FoundVenue => ({
    placeId: `${id}@${center.lat},${center.lng}`,
    name: `${id} ${center.lng}`,
    address: null,
    category: 'Restaurant',
    facts,
    website: null,
    hours: null,
    lat: center.lat,
    lng: center.lng + 0.01,
  })
  return {
    async near({ center, conditions }) {
      calls.push({ conditions })
      return [near(center, 'Veg', { vegetarian: true }), near(center, 'Steak', { vegetarian: false })]
    },
    async byName({ name, center }) {
      return [{ ...near(center, name, {}), name }]
    },
  }
}

describe.skipIf(!url)('venues against Postgres', () => {
  const db = (url ? createDb(url) : null) as Db
  const newUser = (name: string): SessionUser => ({
    id: `test-${randomUUID()}`,
    email: `${randomUUID()}@example.com`,
    name,
  })
  const me = newUser('Tester')
  const friend = newUser('Friend')
  const stranger = newUser('Stranger')
  const calls: { conditions: readonly string[] }[] = []
  const venues: VenueTools = { search: fakeSearch(calls), ratings: null, secret: 'test-secret' }
  const as = (u: SessionUser, tools: VenueTools | null = venues) => createCaller({ db, user: u, towns, venues: tools })

  beforeAll(async () => {
    await db.insert(user).values([me, friend, stranger].map(({ id, email, name }) => ({ id, email, name })))
  })
  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [me.id, friend.id, stranger.id]))
  })

  async function meetupWithStarts(title: string) {
    const { id: meetupId } = await as(me).meetups.create({ title })
    await as(friend).meetups.join({ meetupId })
    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 90 })
    await as(friend).meetups.setMyStart({ meetupId, townId: 3, maxMinutes: 90 })
    return meetupId
  }

  it('keeps needs private: each member sees only their own', async () => {
    const meetupId = await meetupWithStarts('Private needs')
    await as(friend).venues.setMyNeeds({ meetupId, needs: [{ need: 'vegetarian', strength: 'must' }] })
    expect((await as(friend).venues.myNeeds({ meetupId })).needs).toEqual([{ need: 'vegetarian', strength: 'must' }])
    expect((await as(me).venues.myNeeds({ meetupId })).needs).toEqual([])
    await expect(as(stranger).venues.myNeeds({ meetupId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await as(friend).venues.setMyNeeds({ meetupId, needs: [] })
    expect((await as(friend).venues.myNeeds({ meetupId })).needs).toEqual([])
  })

  it("filters the search by someone's must-have without saying whose, and adds a venue from its token", async () => {
    const meetupId = await meetupWithStarts('Dinner')
    await as(friend).venues.setMyNeeds({ meetupId, needs: [{ need: 'vegetarian', strength: 'must' }] })
    calls.length = 0

    const result = await as(me).venues.search({ meetupId, kind: 'restaurant' })
    expect(calls[0]!.conditions).toEqual(['vegetarian'])
    expect(result.venues.length).toBeGreaterThan(0)
    for (const v of result.venues) {
      expect(v.name.startsWith('Veg')).toBe(true)
      expect(v.suitsEveryone).toBe(true)
      expect(v.times.map((t) => t.name).sort()).toEqual(['Friend', 'Tester'])
      expect(JSON.stringify(v)).not.toContain('vegetarian')
    }
    // Searching asked the map at five spots in each fair area.
    expect((result.searchedAreas.length + (result.nearHalfway ? 1 : 0)) * 5).toBe(calls.length)
    expect(result.searchedAreas).not.toContain('Midpoint')

    const first = result.venues[0]!
    const added = await as(me).venues.add({ meetupId, venueToken: first.token, note: 'Big tables' })
    expect(added.label).toBe(`${first.name}, ${first.town}`)
    await expect(as(friend).venues.add({ meetupId, venueToken: first.token })).rejects.toMatchObject({
      code: 'CONFLICT',
    })

    const list = await as(friend).shortlist.list({ meetupId })
    expect(list.kind).toBe('venue')
    expect(list.items[0]!.venue).toMatchObject({ name: first.name, suitsEveryone: true, fitsMe: 'yes' })

    // A token for another meetup, or a changed one, doesn't add anything.
    const other = await meetupWithStarts('Elsewhere')
    await expect(as(me).venues.add({ meetupId: other, venueToken: first.token })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(as(me).venues.add({ meetupId, venueToken: `${first.token}x` })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
  })

  it('shows places from every area it searched, not only the fairest one', async () => {
    const meetupId = await meetupWithStarts('Spread out')
    const centers = new Set<string>()
    const many: VenueSearch = {
      async near({ center }) {
        centers.add(`${center.lat},${center.lng}`)
        return Array.from({ length: 15 }, (_, i) => ({
          placeId: `p${i}@${center.lat},${center.lng}`,
          name: `Place ${i} at ${center.lat},${center.lng}`,
          address: null,
          category: 'Restaurant',
          facts: {},
          website: null,
          hours: null,
          lat: center.lat + i * 0.001,
          lng: center.lng,
        }))
      },
      async byName() {
        return []
      },
    }
    const result = await as(me, { search: many, ratings: null, secret: 'test-secret' }).venues.search({
      meetupId,
      kind: 'restaurant',
    })
    expect(centers.size).toBeGreaterThan(5)
    expect(result.venues).toHaveLength(10)
    // Each area is searched at its center and four spots around it; find the
    // centers, then check every area has a place on the page.
    const key = (c: LatLng) => `${c.lat},${c.lng}`
    const areaOf = new Map<string, string>()
    for (const c of centers) {
      const [lat, lng] = c.split(',').map(Number) as [number, number]
      const spots = searchSpots({ lat, lng }, 5).map(key)
      if (spots.slice(1).every((s) => centers.has(s))) for (const s of spots) areaOf.set(s, c)
    }
    expect(areaOf.size).toBe(centers.size)
    const areasShown = new Set(result.venues.map((v) => areaOf.get(v.name.split(' at ')[1]!)))
    expect(areasShown.size).toBe(centers.size / 5)
    expect(result.more).toBe(true)

    // "Show more" adds a page below and leaves the first page as it was.
    const more = await as(me, { search: many, ratings: null, secret: 'test-secret' }).venues.search({
      meetupId,
      kind: 'restaurant',
      limit: 20,
    })
    expect(more.venues).toHaveLength(20)
    expect(more.venues.slice(0, 10).map((v) => v.placeId)).toEqual(result.venues.map((v) => v.placeId))
    expect(new Set(more.venues.map((v) => v.placeId)).size).toBe(20)
  })

  it('lets a member add their own place, which may not suit everyone when someone has a must-have', async () => {
    const meetupId = await meetupWithStarts('Own place')
    await as(friend).venues.setMyNeeds({ meetupId, needs: [{ need: 'wheelchair', strength: 'must' }] })
    await as(me).venues.addOwn({ meetupId, name: "Grandma's Kitchen", townId: 2 })
    const list = await as(me).shortlist.list({ meetupId })
    expect(list.items[0]!.label).toBe("Grandma's Kitchen, Midway, NC")
    expect(list.items[0]!.venue).toMatchObject({ suitsEveryone: false, fitsMe: 'yes' })
    // The friend sees that it may not suit them; nobody else learns why.
    expect((await as(friend).shortlist.list({ meetupId })).items[0]!.venue!.fitsMe).toBe('unknown')
    await expect(as(me).venues.addOwn({ meetupId, name: "grandma's kitchen", townId: 2 })).rejects.toMatchObject({
      code: 'CONFLICT',
    })

    const times = await as(friend).venues.shortlistTimes({ meetupId })
    expect(times.items).toHaveLength(1)
    expect(times.items[0]!.times.map((t) => t.name).sort()).toEqual(['Friend', 'Tester'])

    await as(me).shortlist.remove({ meetupId, itemId: list.items[0]!.id })
    expect((await as(me).shortlist.list({ meetupId })).kind).toBeNull()
  })

  it('looks a place up by name, and says plainly when search is off', async () => {
    const meetupId = await meetupWithStarts('Lookup')
    const found = await as(me).venues.find({ meetupId, name: 'Blue Plate', townId: 2 })
    expect(found[0]).toMatchObject({ name: 'Blue Plate', town: 'Midway, NC' })
    await as(me).venues.add({ meetupId, venueToken: found[0]!.token })

    expect(await as(me, null).venues.available()).toEqual({ search: false, ratings: false })
    await expect(as(me, null).venues.search({ meetupId, kind: 'bar' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    })
    await expect(as(stranger).venues.search({ meetupId, kind: 'bar' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it("shows Google's stars for search results and shortlisted venues, and nothing to strangers", async () => {
    const meetupId = await meetupWithStarts('Ratings')
    const asked: string[] = []
    const ratings: RatingLookup = {
      async find({ name }) {
        asked.push(name)
        if (name.startsWith('Steak')) throw new Error('Google is down')
        return { rating: 4.4, ratingCount: 120, priceLevel: '$$', priceRange: null, mapsUrl: null, summary: null }
      },
    }
    const withRatings: VenueTools = { ...venues, ratings }
    expect(await as(me, withRatings).venues.available()).toEqual({ search: true, ratings: true })

    const result = await as(me, withRatings).venues.search({ meetupId, kind: 'restaurant' })
    const veg = result.venues.find((v) => v.name.startsWith('Veg'))!
    const steak = result.venues.find((v) => v.name.startsWith('Steak'))!
    const got = await as(friend, withRatings).venues.ratings({ meetupId, venueTokens: [veg.token, steak.token] })
    expect(got.ratings[veg.placeId]).toMatchObject({ rating: 4.4, priceLevel: '$$' })
    // One failed lookup only blanks that venue.
    expect(got.ratings[steak.placeId]).toBeNull()

    // A token for another meetup is ignored, not looked up.
    asked.length = 0
    const other = await meetupWithStarts('Other ratings')
    expect((await as(me, withRatings).venues.ratings({ meetupId: other, venueTokens: [veg.token] })).ratings).toEqual(
      {},
    )
    expect(asked).toEqual([])

    // Shortlisted venues from a search are rated by item id; ones typed in are not.
    await as(me, withRatings).venues.add({ meetupId, venueToken: veg.token })
    await as(me, withRatings).venues.addOwn({ meetupId, name: 'Corner Spot', townId: 2 })
    const items = (await as(me).shortlist.list({ meetupId })).items
    const fromSearch = items.find((i) => i.venue?.name === veg.name)!
    const typed = items.find((i) => i.venue?.name === 'Corner Spot')!
    const byItem = await as(me, withRatings).venues.ratings({ meetupId, itemIds: [fromSearch.id, typed.id] })
    expect(Object.keys(byItem.ratings)).toEqual([fromSearch.id])

    // Without a key there's nothing to show and nothing is asked.
    asked.length = 0
    expect((await as(me).venues.ratings({ meetupId, venueTokens: [veg.token] })).ratings).toEqual({})
    expect(asked).toEqual([])
    await expect(
      as(stranger, withRatings).venues.ratings({ meetupId, venueTokens: [veg.token] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})
