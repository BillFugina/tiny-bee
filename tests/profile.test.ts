import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runPlannerTool } from '../server/agent/tools.js'
import { createDb, type Db } from '../server/db/client.js'
import { meetupMember, memberProfile, user } from '../server/db/schema.js'
import { createMcpServer } from '../server/mcp/server.js'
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

describe('saved preferences without a database', () => {
  it('need a session', async () => {
    const caller = createCaller({ db: noDb, user: null, towns })
    await expect(caller.profile.mine()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await expect(caller.profile.clear()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })
})

// Runs only when a migrated database is available (CI provides one).
const url = process.env.DATABASE_URL
describe.skipIf(!url)('saved preferences against Postgres', () => {
  const db = url ? createDb(url) : noDb
  const newUser = (name: string): SessionUser => ({
    id: `test-${randomUUID()}`,
    email: `${randomUUID()}@example.com`,
    name,
  })
  const pat = newUser('Pat')
  const sam = newUser('Sam')
  const lee = newUser('Lee')
  const as = (u: SessionUser) =>
    createCaller({
      db,
      user: u,
      towns,
      // Exact starts are looked up by address; here the "address" is a point near the town.
      addressSearch: { suggest: async (_t, near) => [{ label: 'Somewhere', lat: near.lat + 0.01, lng: near.lng }] },
    })
  const memberRow = async (meetupId: string, userId: string) => {
    const [row] = await db
      .select()
      .from(meetupMember)
      .where(and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, userId)))
    return row
  }

  beforeAll(async () => {
    await db.insert(user).values([pat, sam, lee].map(({ id, email, name }) => ({ id, email, name })))
  })
  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [pat.id, sam.id, lee.id]))
  })

  it('saves a meetup as the usual, and fills in every new meetup started or joined', async () => {
    expect(await as(pat).profile.mine()).toBeNull()

    const { id: first } = await as(pat).meetups.create({ title: 'First lunch' })
    // Nothing to save without a start.
    await expect(as(pat).profile.saveFromMeetup({ meetupId: first })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(await as(pat).profile.forMeetup({ meetupId: first })).toEqual({
      saved: null,
      matchesSaved: false,
      canSave: false,
    })

    await as(pat).meetups.setMyStart({ meetupId: first, townId: 1, maxMinutes: 45 })
    const [spot] = await as(pat).meetups.suggestAddresses({ meetupId: first, q: '1 Main St' })
    await as(pat).meetups.setMyExactStart({ meetupId: first, lat: spot!.lat, lng: spot!.lng })
    await as(pat).venues.setMyNeeds({
      meetupId: first,
      needs: [
        { need: 'vegetarian', strength: 'must' },
        { need: 'outdoor_seating', strength: 'nice' },
      ],
    })
    expect((await as(pat).profile.forMeetup({ meetupId: first })).canSave).toBe(true)

    const { saved } = await as(pat).profile.saveFromMeetup({ meetupId: first })
    expect(saved).toEqual({
      start: { townId: 1, label: 'Westford, NC' },
      maxMinutes: 45,
      exactStart: true,
      venueNeeds: [
        { need: 'outdoor_seating', strength: 'nice' },
        { need: 'vegetarian', strength: 'must' },
      ],
    })
    expect(await as(pat).profile.mine()).toEqual(saved)
    // The exact point never goes back to the browser.
    expect(JSON.stringify(await as(pat).profile.mine())).not.toMatch(/35\.01/)
    expect(await as(pat).profile.forMeetup({ meetupId: first })).toMatchObject({ matchesSaved: true })

    // A meetup Pat starts begins with the usual.
    const { id: second } = await as(pat).meetups.create({ title: 'Second lunch' })
    expect(await memberRow(second, pat.id)).toMatchObject({
      startTownId: 1,
      startLabel: 'Westford, NC',
      maxMinutes: 45,
      exactLat: 35.01,
      exactLng: -80,
      venueNeeds: [
        { need: 'outdoor_seating', strength: 'nice' },
        { need: 'vegetarian', strength: 'must' },
      ],
    })
    expect(await as(pat).profile.forMeetup({ meetupId: second })).toMatchObject({ matchesSaved: true })

    // So does one Pat joins; others see only the town.
    const { id: samsMeetup } = await as(sam).meetups.create({ title: "Sam's dinner" })
    await as(pat).meetups.join({ meetupId: samsMeetup })
    expect(await memberRow(samsMeetup, pat.id)).toMatchObject({ startTownId: 1, maxMinutes: 45, exactLat: 35.01 })
    const samsView = await as(sam).meetups.get({ meetupId: samsMeetup })
    expect(samsView.members.find((m) => !m.isMe)).toMatchObject({ start: { townId: 1, label: 'Westford, NC' } })
    expect(samsView.myExactStart).toBe(false)
    expect(JSON.stringify(samsView)).not.toMatch(/35\.01/)
    // Sam has saved nothing, and can't reach Pat's.
    expect(await as(sam).profile.mine()).toBeNull()
    expect(await as(sam).profile.forMeetup({ meetupId: samsMeetup })).toMatchObject({ saved: null })
  })

  it('keeps per-meetup changes to that meetup, and can put the usual back', async () => {
    const { id: meetupId } = await as(pat).meetups.create({ title: 'Just this once' })
    expect(await as(pat).profile.forMeetup({ meetupId })).toMatchObject({ matchesSaved: true })

    await as(pat).meetups.setMyStart({ meetupId, townId: 3, maxMinutes: 90 })
    await as(pat).venues.setMyNeeds({ meetupId, needs: [] })
    expect(await as(pat).profile.forMeetup({ meetupId })).toMatchObject({ matchesSaved: false, canSave: true })
    // What's saved hasn't moved.
    expect(await as(pat).profile.mine()).toMatchObject({ start: { townId: 1 }, maxMinutes: 45, exactStart: true })
    // The new town dropped the exact start, as it does without saved preferences.
    expect(await memberRow(meetupId, pat.id)).toMatchObject({ startTownId: 3, exactLat: null, venueNeeds: [] })

    await as(pat).profile.applyToMeetup({ meetupId })
    expect(await memberRow(meetupId, pat.id)).toMatchObject({ startTownId: 1, maxMinutes: 45, exactLat: 35.01 })
    expect(await as(pat).profile.forMeetup({ meetupId })).toMatchObject({ matchesSaved: true })

    // Joining again never refills a meetup someone already changed.
    const { id: samsMeetup } = await as(sam).meetups.create({ title: 'Rejoin' })
    await as(pat).meetups.join({ meetupId: samsMeetup })
    await as(pat).meetups.setMyStart({ meetupId: samsMeetup, townId: 2, maxMinutes: 30 })
    await as(pat).meetups.join({ meetupId: samsMeetup })
    expect(await memberRow(samsMeetup, pat.id)).toMatchObject({ startTownId: 2, maxMinutes: 30 })

    // Nothing to apply without saved preferences, and members only.
    await expect(as(lee).profile.applyToMeetup({ meetupId: samsMeetup })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await as(lee).meetups.join({ meetupId: samsMeetup })
    expect(await memberRow(samsMeetup, lee.id)).toMatchObject({ startTownId: null, venueNeeds: [] })
    await expect(as(lee).profile.applyToMeetup({ meetupId: samsMeetup })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('forgets the exact address or everything, leaving existing meetups as they are', async () => {
    const { id: before } = await as(pat).meetups.create({ title: 'Before forgetting' })

    await as(pat).profile.forgetExactStart()
    expect(await as(pat).profile.mine()).toMatchObject({ exactStart: false, start: { townId: 1 } })
    const { id: after } = await as(pat).meetups.create({ title: 'After forgetting the address' })
    expect(await memberRow(after, pat.id)).toMatchObject({ startTownId: 1, exactLat: null, exactLng: null })
    expect(await memberRow(before, pat.id)).toMatchObject({ exactLat: 35.01 })

    await as(pat).profile.clear()
    expect(await as(pat).profile.mine()).toBeNull()
    const { id: fresh } = await as(pat).meetups.create({ title: 'Clean slate' })
    expect(await memberRow(fresh, pat.id)).toMatchObject({ startTownId: null, maxMinutes: null, venueNeeds: [] })
    expect(await memberRow(before, pat.id)).toMatchObject({ startTownId: 1, maxMinutes: 45 })
  })

  it('refuses a half-written saved start at the database', async () => {
    await expect(db.insert(memberProfile).values({ userId: lee.id, startTownId: 1, maxMinutes: 60 })).rejects.toThrow()
    await expect(db.insert(memberProfile).values({ userId: lee.id, exactLat: 35, exactLng: -80 })).rejects.toThrow()
  })

  it('lets the planner and a connected agent save and use them', async () => {
    const { id: meetupId } = await as(lee).meetups.create({ title: 'Planner saves' })
    const ctx = { db, towns, meetupId, userId: lee.id, exactAddressOffered: false }
    const getMeetup = async () =>
      JSON.parse((await runPlannerTool(ctx, 'get_meetup', {})).content) as {
        me: { savedPreferences: unknown; matchesSavedPreferences: boolean }
      }

    expect((await getMeetup()).me).toMatchObject({ savedPreferences: null, matchesSavedPreferences: false })
    expect(await runPlannerTool(ctx, 'save_my_preferences', {})).toMatchObject({ isError: true })
    await runPlannerTool(ctx, 'set_my_start', { townId: 3, maxMinutes: 60 })
    await runPlannerTool(ctx, 'set_venue_needs', { needs: [{ need: 'vegan', strength: 'must' }] })
    expect(await runPlannerTool(ctx, 'save_my_preferences', {})).toMatchObject({ isError: false })
    expect((await getMeetup()).me).toEqual(
      expect.objectContaining({
        savedPreferences: {
          start: 'Eastford, NC',
          maxMinutes: 60,
          exactAddressSaved: false,
          venueNeeds: [{ need: 'vegan', strength: 'must' }],
        },
        matchesSavedPreferences: true,
      }),
    )

    // Over MCP, joining fills them in, and use_my_saved_preferences puts them back.
    const server = createMcpServer({ db, towns, userId: lee.id, origin: null })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-agent', version: '1.0.0' })
    await Promise.all([server.connect(serverSide), client.connect(clientSide)])
    const call = async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as CallToolResult

    const { tools } = await client.listTools()
    for (const name of ['save_my_preferences', 'use_my_saved_preferences']) {
      expect(tools.find((t) => t.name === name)?.inputSchema.required).toContain('meetupId')
    }

    const { id: samsMeetup } = await as(sam).meetups.create({ title: 'Agent join' })
    expect((await call('join_meetup', { invite: samsMeetup })).isError).toBeFalsy()
    expect(await memberRow(samsMeetup, lee.id)).toMatchObject({ startTownId: 3, maxMinutes: 60 })
    await as(lee).meetups.setMyStart({ meetupId: samsMeetup, townId: 1, maxMinutes: 20 })
    expect((await call('use_my_saved_preferences', { meetupId: samsMeetup })).isError).toBeFalsy()
    expect(await memberRow(samsMeetup, lee.id)).toMatchObject({ startTownId: 3, maxMinutes: 60 })
  })
})
