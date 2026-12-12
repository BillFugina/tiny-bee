import { randomUUID } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { LatLng } from '../domain/index.js'
import { createDb, type Db } from '../server/db/client.js'
import { user } from '../server/db/schema.js'
import type { MapTools } from '../server/maps/configured.js'
import { geoapifyReach, googleReach, toMultiPolygon, type ReachArea, type ReachProvider } from '../server/maps/reach.js'
import { createTownDirectory } from '../server/places/directory.js'
import { appRouter } from '../server/routers/index.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { fixtureTowns } from './fixtures/towns.js'
import { groupPins, pinLetter, toPixels } from '../src/lib/mapGroups.js'

const square: number[][] = [
  [-80.123456789, 35.0],
  [-79.9, 35.0],
  [-79.9, 35.1],
  [-80.123456789, 35.0],
]

describe('reach areas', () => {
  it('turns any polygon GeoJSON into one MultiPolygon with rounded points', () => {
    const area = toMultiPolygon({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [square] } }],
    })
    expect(area.type).toBe('MultiPolygon')
    expect(area.coordinates).toHaveLength(1)
    expect(area.coordinates[0]![0]![0]).toEqual([-80.12346, 35])
    expect(toMultiPolygon({ type: 'MultiPolygon', coordinates: [[square], [square]] }).coordinates).toHaveLength(2)
  })

  it('refuses shapes that are not polygons', () => {
    expect(() => toMultiPolygon(null)).toThrow()
    expect(() => toMultiPolygon({ type: 'Point', coordinates: [1, 2] })).toThrow()
    expect(() => toMultiPolygon({ type: 'Polygon', coordinates: [[[1, 2]]] })).toThrow()
    expect(() => toMultiPolygon({ type: 'FeatureCollection', features: [] })).toThrow()
  })

  it('asks Google for a drive from the town, capped at an hour', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return Response.json({ isochrone: { geoJson: { type: 'MultiPolygon', coordinates: [[square]] } } })
    }) as unknown as typeof fetch
    const reach = googleReach('server-key', { fetchImpl })
    expect(reach.maxMinutes).toBe(60)
    const area = await reach.area({ lat: 35, lng: -80 }, 90)
    expect(area.coordinates).toHaveLength(1)
    const { url, init } = calls[0]!
    expect(url).toBe('https://isochrones.googleapis.com/v1/isochrones:generate')
    expect((init.headers as Record<string, string>)['X-Goog-Api-Key']).toBe('server-key')
    expect(JSON.parse(init.body as string)).toMatchObject({
      location: { latitude: 35, longitude: -80 },
      travelDuration: '3600s',
      travelMode: 'DRIVE',
      travelDirection: 'FROM',
    })
  })

  it('reports a failed Google call without its body', async () => {
    const fetchImpl = (async () =>
      new Response('denied for key server-key', { status: 403 })) as unknown as typeof fetch
    await expect(googleReach('server-key', { fetchImpl }).area({ lat: 35, lng: -80 }, 30)).rejects.toThrow(
      'Google isochrones answered 403',
    )
  })

  it('can draw with Geoapify instead', async () => {
    const urls: URL[] = []
    const fetchImpl = (async (url: string) => {
      urls.push(new URL(url))
      return Response.json({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[square]] } }],
      })
    }) as unknown as typeof fetch
    const reach = geoapifyReach('geo-key', { fetchImpl, maxMinutes: 30 })
    await reach.area({ lat: 35, lng: -80 }, 45)
    const url = urls[0]!
    expect(url.origin + url.pathname).toBe('https://api.geoapify.com/v1/isoline')
    expect(url.searchParams.get('range')).toBe('1800')
    expect(url.searchParams.get('mode')).toBe('drive')
    expect(url.searchParams.get('lat')).toBe('35')
    expect(url.searchParams.get('lon')).toBe('-80')
  })
})

const createCaller = createCallerFactory(appRouter)
const towns = createTownDirectory(fixtureTowns)
const url = process.env.DATABASE_URL

describe.skipIf(!url)('meetup maps against Postgres', () => {
  const db = (url ? createDb(url) : null) as Db
  const newUser = (name: string): SessionUser => ({
    id: `test-${randomUUID()}`,
    email: `${randomUUID()}@example.com`,
    name,
  })
  const me = newUser('Tester')
  const friend = newUser('Friend')
  const stranger = newUser('Stranger')
  const asked: { origin: LatLng; minutes: number }[] = []
  const area: ReachArea = { type: 'MultiPolygon', coordinates: [[square]] }
  const reach: ReachProvider = {
    source: 'google',
    maxMinutes: 60,
    async area(origin, minutes) {
      asked.push({ origin, minutes })
      if (origin.lng === -79) throw new Error('down')
      return area
    },
  }
  const maps: MapTools = { browser: { key: 'browser-key', mapId: null }, reach }
  const as = (u: SessionUser, tools: MapTools | null = maps) => createCaller({ db, user: u, towns, maps: tools })

  beforeAll(async () => {
    await db.insert(user).values([me, friend, stranger].map(({ id, email, name }) => ({ id, email, name })))
  })
  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [me.id, friend.id, stranger.id]))
  })

  it('hands out the browser key only when maps are on, signed in or not', async () => {
    expect(await as(me).maps.config()).toEqual({ key: 'browser-key', mapId: null })
    expect(await as(me, null).maps.config()).toBeNull()
    // The sample meetup shows a map to visitors who haven't signed in.
    const visitor = createCaller({ db, user: null, towns, maps })
    expect(await visitor.maps.config()).toEqual({ key: 'browser-key', mapId: null })
  })

  it("draws each member's area from their town, never their exact address, capped at an hour", async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Map test' })
    await as(friend).meetups.join({ meetupId })
    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 90 })
    await as(me).meetups.setMyExactStart({ meetupId, lat: 35.01, lng: -80.01 })
    await as(friend).meetups.setMyStart({ meetupId, townId: 3, maxMinutes: 45 })
    asked.length = 0

    const view = await as(me).maps.people({ meetupId })
    expect(view.reach).toEqual({ source: 'google', maxMinutes: 60 })
    expect(asked).toEqual(
      expect.arrayContaining([
        { origin: { lat: 35, lng: -80 }, minutes: 60 },
        { origin: { lat: 35, lng: -79 }, minutes: 45 },
      ]),
    )
    const mine = view.people.find((p) => p.isMe)!
    expect(mine).toMatchObject({ lat: 35, lng: -80, maxMinutes: 90, shownMinutes: 60, area })
    expect(JSON.stringify(view)).not.toContain('35.01')
    // Friend's area failed: the rest still shows, and the page is told.
    const theirs = view.people.find((p) => !p.isMe)!
    expect(theirs).toMatchObject({ name: 'Friend', town: expect.stringContaining('Eastford'), area: null })
    expect(view.failed).toBe(true)
  })

  it('shows pins without areas when reach is off, and only to members', async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Map test 2' })
    await as(me).meetups.setMyStart({ meetupId, townId: 2, maxMinutes: 30 })
    const view = await as(me, { browser: null, reach: null }).maps.people({ meetupId })
    expect(view.reach).toBeNull()
    expect(view.people).toEqual([expect.objectContaining({ lat: 35, lng: -79.5, area: null, shownMinutes: 30 })])
    await expect(as(stranger).maps.people({ meetupId })).rejects.toThrow('Join this meetup')
  })
})

describe('groupPins', () => {
  const venue = (id: string, lat: number, lng: number) => ({ id, lat, lng, kind: 'venue' })
  // Three Morrisville places a few hundred meters apart, and one in Cary about 8 km away.
  const pins = [
    venue('a', 35.8235, -78.8256),
    venue('b', 35.8251, -78.8231),
    venue('c', 35.8219, -78.8282),
    venue('d', 35.7915, -78.7811),
    { id: 'me', lat: 35.8235, lng: -78.8256, kind: 'person' },
  ]
  const ids = (groups: { id: string }[][]) =>
    groups.map((g) =>
      g
        .map((p) => p.id)
        .sort()
        .join(''),
    )

  it('puts places too close to tell apart at a region zoom into one group', () => {
    expect(ids(groupPins(pins, 10)).sort()).toEqual(['abc', 'd', 'me'])
  })

  it('shows every place on its own once zoomed in', () => {
    expect(ids(groupPins(pins, 16)).sort()).toEqual(['a', 'b', 'c', 'd', 'me'])
  })

  it('never groups people with places', () => {
    expect(groupPins(pins, 5).find((g) => g.some((p) => p.id === 'me'))).toHaveLength(1)
  })

  it('merges a chain of near places so no two drawn pins overlap', () => {
    // At zoom 10 a pixel is about 0.00137 degrees of longitude: offsets of 0, 25 and 27 pixels.
    const px = 360 / (256 * 2 ** 10)
    const chain = [venue('x', 0, 0), venue('y', 0, 25 * px), venue('z', 0, 27 * px)]
    expect(ids(groupPins(chain, 10))).toEqual(['xyz'])
  })

  it('places a point where Google does', () => {
    expect(toPixels(0, 0, 0)).toEqual({ x: 128, y: 128 })
  })
})

describe('pinLetter', () => {
  it('goes A to Z, then AA on', () => {
    expect([0, 1, 25, 26, 27, 39].map(pinLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AN'])
  })
})
