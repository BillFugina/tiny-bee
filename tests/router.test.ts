import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { TravelTimeProvider } from '../domain/index.js'
import { createDb, type Db } from '../server/db/client.js'
import { meetupMember, travelTime, user } from '../server/db/schema.js'
import type { AddressSearch } from '../server/places/address.js'
import { createTownDirectory } from '../server/places/directory.js'
import { appRouter } from '../server/routers/index.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { fixtureTowns } from './fixtures/towns.js'

const createCaller = createCallerFactory(appRouter)
const towns = createTownDirectory(fixtureTowns)
const noDb = new Proxy({} as Db, {
  get() {
    throw new Error('this test should not touch the database')
  },
})

describe('public procedures', () => {
  it('health reports configuration without throwing', async () => {
    const result = await createCaller({ db: noDb, user: null, towns }).health()
    expect(result.checks).toEqual({
      authSecret: (process.env.BETTER_AUTH_SECRET ?? '').length >= 32,
      database: expect.any(String),
    })
  })

  it('invite preview validates input before touching the database', async () => {
    await expect(
      createCaller({ db: noDb, user: null, towns }).meetups.invitePreview({ meetupId: 'not-a-uuid' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('me is null when signed out', async () => {
    expect(await createCaller({ db: noDb, user: null, towns }).me()).toBeNull()
  })
})

describe('protected procedures', () => {
  it('reject callers without a session', async () => {
    await expect(createCaller({ db: noDb, user: null, towns }).meetups.listMine()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    })
  })

  it('validate input before touching the database', async () => {
    const caller = createCaller({ db: noDb, user: { id: 'u', email: 'u@example.com', name: 'U' }, towns })
    await expect(caller.meetups.create({ title: 'x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(caller.meetups.get({ meetupId: 'not-a-uuid' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(caller.meetups.setMyStart({ meetupId: randomUUID(), townId: 1, maxMinutes: 5 })).rejects.toMatchObject(
      { code: 'BAD_REQUEST' },
    )
    await expect(caller.places.search({ q: 'w' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(caller.meetups.suggestAddresses({ meetupId: randomUUID(), q: 'ab' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(caller.meetups.setMyExactStart({ meetupId: randomUUID(), lat: 91, lng: 0 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
  })

  it('search towns without touching the database', async () => {
    const caller = createCaller({ db: noDb, user: { id: 'u', email: 'u@example.com', name: 'U' }, towns })
    expect(await caller.places.search({ q: 'westford, ma' })).toEqual([{ id: 5, label: 'Westford, MA' }])
  })
})

// Runs only when a migrated database is available (CI provides one; locally,
// set DATABASE_URL to a disposable database and run `npm run db:migrate`).
const url = process.env.DATABASE_URL
describe.skipIf(!url)('meetups against Postgres', () => {
  const db = url ? createDb(url) : noDb
  const newUser = (name: string): SessionUser => ({
    id: `test-${randomUUID()}`,
    email: `${randomUUID()}@example.com`,
    name,
  })
  const me = newUser('Tester')
  const friend = newUser('Friend')
  const stranger = newUser('Stranger')
  const as = (u: SessionUser) => createCaller({ db, user: u, towns })

  beforeAll(async () => {
    await db.insert(user).values([me, friend, stranger].map(({ id, email, name }) => ({ id, email, name })))
  })

  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [me.id, friend.id, stranger.id]))
  })

  it('creates a meetup and lists it with the organizer role', async () => {
    const created = await as(me).meetups.create({ title: '  Saturday brunch  ' })
    expect(created.title).toBe('Saturday brunch')

    const mine = await as(me).meetups.listMine()
    expect(mine).toEqual([
      expect.objectContaining({
        id: created.id,
        title: 'Saturday brunch',
        role: 'organizer',
        phase: 'planning',
        memberCount: 1,
      }),
    ])
  })

  it('lets someone with the link join, set a start and see fair areas', async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Halfway lunch' })

    // Signed out, the link shows only the title and the organizer's name.
    const signedOut = await createCaller({ db, user: null, towns }).meetups.invitePreview({ meetupId })
    expect(signedOut).toEqual({ title: 'Halfway lunch', organizer: 'Tester' })

    const preview = await as(friend).meetups.preview({ meetupId })
    expect(preview).toMatchObject({ title: 'Halfway lunch', organizer: 'Tester', memberCount: 1, isMember: false })
    await expect(as(friend).meetups.get({ meetupId })).rejects.toMatchObject({ code: 'FORBIDDEN' })

    await as(friend).meetups.join({ meetupId })
    await as(friend).meetups.join({ meetupId }) // joining twice is harmless
    expect((await as(friend).meetups.preview({ meetupId })).memberCount).toBe(2)

    const waiting = await as(me).meetups.fairAreas({ meetupId })
    expect(waiting).toMatchObject({ ready: 0, waitingOn: ['Tester', 'Friend'], areas: [] })

    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 90 })
    await as(friend).meetups.setMyStart({ meetupId, townId: 3, maxMinutes: 90 })

    const page = await as(friend).meetups.get({ meetupId })
    expect(page.members).toEqual([
      expect.objectContaining({
        name: 'Tester',
        role: 'organizer',
        isMe: false,
        maxMinutes: 90,
        start: { townId: 1, label: 'Westford, NC' },
      }),
      expect.objectContaining({
        name: 'Friend',
        role: 'member',
        isMe: true,
        maxMinutes: 90,
        start: { townId: 3, label: 'Eastford, NC' },
      }),
    ])

    const fair = await as(me).meetups.fairAreas({ meetupId })
    expect(fair).toMatchObject({ estimated: true, ready: 2, waitingOn: [] })
    expect(fair.areas.length).toBeGreaterThan(0)
    // Halfway between the two, Midway (or the computed midpoint) is fairest.
    expect(['Midway, NC', 'Midpoint']).toContain(fair.areas[0]!.name)
    for (const area of fair.areas) {
      expect(area.times.map((t) => t.name).sort()).toEqual(['Friend', 'Tester'])
      expect(area.longest).toBeLessThanOrEqual(90)
    }
    for (let i = 1; i < fair.areas.length; i++) {
      expect(fair.areas[i]!.longest).toBeGreaterThanOrEqual(fair.areas[i - 1]!.longest)
    }
  })

  it('scores finalists on real drive times when a provider is set, and falls back to estimates if it fails', async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Real roads' })
    await as(friend).meetups.join({ meetupId })
    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 90 })
    await as(friend).meetups.setMyStart({ meetupId, townId: 3, maxMinutes: 90 })

    // Every trip takes 42 minutes on these "roads".
    const flat: TravelTimeProvider = { matrix: async (o, d) => o.map(() => d.map(() => 42)) }
    const real = await createCaller({ db, user: me, towns, travelTimes: flat }).meetups.fairAreas({ meetupId })
    expect(real.estimated).toBe(false)
    expect(real.areas.length).toBeGreaterThan(0)
    for (const area of real.areas) expect(area.times.map((t) => t.minutes)).toEqual([42, 42])

    const down: TravelTimeProvider = {
      matrix: async () => {
        throw new Error('routing is down')
      },
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fallback = await createCaller({ db, user: me, towns, travelTimes: down }).meetups.fairAreas({ meetupId })
    errors.mockRestore()
    expect(fallback.estimated).toBe(true)
    expect(fallback.areas.length).toBeGreaterThan(0)
  })

  it('offers the closest misses when nowhere fits everyone', async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Too far apart' })
    await as(friend).meetups.join({ meetupId })
    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 15 })
    await as(friend).meetups.setMyStart({ meetupId, townId: 3, maxMinutes: 15 })

    const fair = await as(friend).meetups.fairAreas({ meetupId })
    expect(fair.areas).toEqual([])
    expect(fair.closestMisses.length).toBeGreaterThan(0)
    expect(fair.closestMisses[0]!.overLimitCount).toBeGreaterThan(0)
  })

  it('keeps non-members out and rejects unknown towns', async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Members only' })
    await expect(as(stranger).meetups.fairAreas({ meetupId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(as(stranger).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 60 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(as(me).meetups.setMyStart({ meetupId, townId: 999, maxMinutes: 60 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(as(stranger).meetups.preview({ meetupId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      createCaller({ db, user: null, towns }).meetups.invitePreview({ meetupId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(as(stranger).meetups.join({ meetupId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('keeps an exact start private and uses it only for real drive times', async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Exact start' })
    await as(friend).meetups.join({ meetupId })
    const lookups: string[] = []
    const search: AddressSearch = {
      suggest: async (text, near) => {
        lookups.push(text)
        return [{ label: '12 Elm St, Westford, NC', lat: near.lat + 0.0912345, lng: near.lng + 0.0456789 }]
      },
    }
    const withSearch = (u: SessionUser, travelTimes?: TravelTimeProvider) =>
      createCaller({ db, user: u, towns, addressSearch: search, travelTimes })

    // Needs a town first, and stays off without a search provider.
    await expect(withSearch(me).meetups.suggestAddresses({ meetupId, q: '12 Elm' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 120 })
    await as(friend).meetups.setMyStart({ meetupId, townId: 3, maxMinutes: 120 })
    await expect(as(me).meetups.suggestAddresses({ meetupId, q: '12 Elm' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    })
    expect((await as(me).meetups.get({ meetupId })).addressSearch).toBe(false)
    expect((await withSearch(me).meetups.get({ meetupId })).addressSearch).toBe(true)
    await expect(withSearch(stranger).meetups.suggestAddresses({ meetupId, q: '12 Elm' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })

    const [pick] = await withSearch(me).meetups.suggestAddresses({ meetupId, q: '12 Elm' })
    expect(lookups).toEqual(['12 Elm'])
    expect(pick).toMatchObject({ label: '12 Elm St, Westford, NC' })

    // Too far from the town, or set by someone outside the meetup: refused.
    await expect(as(me).meetups.setMyExactStart({ meetupId, lat: 35.0, lng: -79.0 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(as(stranger).meetups.setMyExactStart({ meetupId, lat: 35.0, lng: -80.0 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })

    await as(me).meetups.setMyExactStart({ meetupId, lat: pick!.lat, lng: pick!.lng })
    const mine = and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, me.id))
    const [saved] = await db
      .select({ lat: meetupMember.exactLat, lng: meetupMember.exactLng })
      .from(meetupMember)
      .where(mine)
    expect(saved).toEqual({ lat: 35.091, lng: -79.954 }) // rounded to about 100 m

    // Only the member themself hears that it's set, and nobody gets the point back.
    expect((await as(me).meetups.get({ meetupId })).myExactStart).toBe(true)
    const theirView = await as(friend).meetups.get({ meetupId })
    expect(theirView.myExactStart).toBe(false)
    expect(JSON.stringify(theirView)).not.toMatch(/35\.091|79\.954/)
    expect(theirView.members.find((m) => !m.isMe)?.start).toEqual({ townId: 1, label: 'Westford, NC' })

    // Real drive times start from the exact point; estimates (which others could work back) from the town.
    let origins: { lat: number; lng: number }[] = []
    const flat: TravelTimeProvider = {
      matrix: async (o, d) => {
        origins = [...o]
        return o.map(() => d.map(() => 42))
      },
    }
    const real = await withSearch(friend, flat).meetups.fairAreas({ meetupId })
    expect(real.estimated).toBe(false)
    expect(origins).toEqual([
      { lat: 35.091, lng: -79.954 },
      { lat: 35.0, lng: -79.0 },
    ])
    expect(JSON.stringify(real)).not.toMatch(/35\.091|79\.954/)
    const estimate = await as(friend).meetups.fairAreas({ meetupId })
    const plainTimes = estimate.areas.map((a) => a.times.map((t) => t.minutes))
    await as(me).meetups.clearMyExactStart({ meetupId })
    expect((await as(friend).meetups.fairAreas({ meetupId })).areas.map((a) => a.times.map((t) => t.minutes))).toEqual(
      plainTimes,
    )

    // Removing it clears the point and any cached trips from it.
    await as(me).meetups.setMyExactStart({ meetupId, lat: pick!.lat, lng: pick!.lng })
    await db
      .insert(travelTime)
      .values({ origin: '35.09100,-79.95400', destination: '0,0', minutes: 5 })
      .onConflictDoNothing()
    await as(me).meetups.clearMyExactStart({ meetupId })
    expect((await as(me).meetups.get({ meetupId })).myExactStart).toBe(false)
    expect(await db.select().from(travelTime).where(eq(travelTime.origin, '35.09100,-79.95400'))).toEqual([])

    // Same town keeps it; a different town drops it.
    await as(me).meetups.setMyExactStart({ meetupId, lat: pick!.lat, lng: pick!.lng })
    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 90 })
    expect((await as(me).meetups.get({ meetupId })).myExactStart).toBe(true)
    await as(me).meetups.setMyStart({ meetupId, townId: 2, maxMinutes: 90 })
    expect((await as(me).meetups.get({ meetupId })).myExactStart).toBe(false)

    // The database refuses half a point, or a point with no town under it.
    await expect(db.update(meetupMember).set({ exactLat: 35.1 }).where(mine)).rejects.toThrow()
    await expect(
      db
        .update(meetupMember)
        .set({
          startTownId: null,
          startLabel: null,
          startLat: null,
          startLng: null,
          maxMinutes: null,
          exactLat: 35.1,
          exactLng: -79.9,
        })
        .where(mine),
    ).rejects.toThrow()
  })

  it('leaves an email-like organizer name out of the invite, signed out or in', async () => {
    const emailNamed = newUser('someone@example.com')
    await db.insert(user).values({ id: emailNamed.id, email: emailNamed.email, name: emailNamed.name })
    try {
      const { id: meetupId } = await as(emailNamed).meetups.create({ title: 'Quiz night' })
      const invite = await createCaller({ db, user: null, towns }).meetups.invitePreview({ meetupId })
      expect(invite).toEqual({ title: 'Quiz night', organizer: null })
      const preview = await as(friend).meetups.preview({ meetupId })
      expect(preview).toMatchObject({ title: 'Quiz night', organizer: null, isMember: false })
    } finally {
      await db.delete(user).where(eq(user.id, emailNamed.id))
    }
  })

  it('refuses a half-written start at the database', async () => {
    const { id: meetupId } = await as(me).meetups.create({ title: 'Constraint check' })
    const mine = and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, me.id))
    await expect(db.update(meetupMember).set({ startTownId: 1, maxMinutes: 60 }).where(mine)).rejects.toThrow()

    await as(me).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 60 })
    await expect(db.update(meetupMember).set({ startLat: null }).where(mine)).rejects.toThrow()
    await db
      .update(meetupMember)
      .set({ startTownId: null, startLabel: null, startLat: null, startLng: null, maxMinutes: null })
      .where(mine)
  })
})
