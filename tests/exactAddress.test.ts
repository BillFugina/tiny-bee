import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { plannerToolDefinitions, runPlannerTool, type ToolContext } from '../server/agent/tools.js'
import { createDb, type Db } from '../server/db/client.js'
import { meetupMember, user } from '../server/db/schema.js'
import type { AddressSearch, AddressSuggestion } from '../server/places/address.js'
import { createTownDirectory } from '../server/places/directory.js'
import { appRouter } from '../server/routers/index.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { fixtureTowns } from './fixtures/towns.js'

const createCaller = createCallerFactory(appRouter)
const towns = createTownDirectory(fixtureTowns)

describe('exact address tools for the planner', () => {
  it('include setting and removing an exact address', () => {
    const names = plannerToolDefinitions.map((t) => t.name)
    expect(names).toContain('set_my_exact_address')
    expect(names).toContain('clear_my_exact_address')
  })
})

/** A stand-in for Geoapify that answers from a fixed list and records what it was asked. */
function fakeSearch(answer: AddressSuggestion[]) {
  const asked: string[] = []
  const search: AddressSearch = {
    async suggest(text) {
      asked.push(text)
      return answer
    },
  }
  return { search, asked }
}

const url = process.env.DATABASE_URL
const noDb = new Proxy({} as Db, {
  get() {
    throw new Error('this test should not touch the database')
  },
})

describe.skipIf(!url)('changing an exact address on a meetup already joined', () => {
  const db = url ? createDb(url) : noDb
  const newUser = (name: string): SessionUser => ({
    id: `test-${randomUUID()}`,
    email: `${randomUUID()}@example.com`,
    name,
  })
  const org = newUser('Organizer')
  const ben = newUser('Ben')
  // Lookups are capped per member, so the cap test starts from a member who hasn't looked anything up.
  const pat = newUser('Pat')
  const as = (u: SessionUser) => createCaller({ db, user: u, towns })

  async function meetupWithStart() {
    const { id: meetupId } = await as(org).meetups.create({ title: 'Dinner' })
    await as(ben).meetups.join({ meetupId })
    // Westford, NC is at 35.0, -80.0.
    await as(org).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 45 })
    return meetupId
  }

  const exactOf = async (meetupId: string, u: SessionUser) => {
    const [row] = await db
      .select({ lat: meetupMember.exactLat, lng: meetupMember.exactLng })
      .from(meetupMember)
      .where(and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, u.id)))
    return row
  }

  beforeAll(async () => {
    await db.insert(user).values([org, ben, pat].map(({ id, email, name }) => ({ id, email, name })))
  })

  afterAll(async () => {
    await db.delete(user).where(inArray(user.id, [org.id, ben.id, pat.id]))
  })

  it('lets the planner save an address with a unit number, then change and remove it', async () => {
    const meetupId = await meetupWithStart()
    const first = fakeSearch([{ label: '100 Avery Ave, Westford, NC', lat: 35.1234, lng: -79.8761 }])
    const ctx = (search: AddressSearch): ToolContext => ({
      db,
      towns,
      meetupId,
      userId: org.id,
      addressSearch: search,
    })

    const saved = await runPlannerTool(ctx(first.search), 'set_my_exact_address', {
      address: '100 Avery #109, Westford, NC 27517, USA',
    })
    expect(saved.isError).toBe(false)
    expect(JSON.parse(saved.content)).toEqual({ exactStart: true, matched: '100 Avery Ave, Westford, NC' })
    expect(first.asked).toEqual(['100 Avery #109, Westford, NC 27517, USA'])
    // Only the rounded point is kept.
    expect(await exactOf(meetupId, org)).toEqual({ lat: 35.123, lng: -79.876 })

    const moved = fakeSearch([{ label: '7 Pine St, Westford, NC', lat: 35.05, lng: -80.05 }])
    const changed = await runPlannerTool(ctx(moved.search), 'set_my_exact_address', { address: '7 Pine St, Westford' })
    expect(changed.isError).toBe(false)
    expect(await exactOf(meetupId, org)).toEqual({ lat: 35.05, lng: -80.05 })

    const view = await runPlannerTool({ ...ctx(moved.search), exactAddressOffered: true }, 'get_meetup', {})
    expect(JSON.parse(view.content).me.exactAddress).toEqual({ offered: true, saved: true })

    const cleared = await runPlannerTool(ctx(moved.search), 'clear_my_exact_address', {})
    expect(cleared.isError).toBe(false)
    expect(await exactOf(meetupId, org)).toEqual({ lat: null, lng: null })
  })

  it('says so when nothing matches, or the match is far from the town, and keeps what was there', async () => {
    const meetupId = await meetupWithStart()
    await as(org).meetups.setMyExactStart({ meetupId, lat: 35.01, lng: -80.01 })
    const base = { db, towns, meetupId, userId: org.id }

    const none = await runPlannerTool({ ...base, addressSearch: fakeSearch([]).search }, 'set_my_exact_address', {
      address: '1 Nowhere Ln, Westford',
    })
    expect(none).toEqual({ content: 'No address matches that near your starting town.', isError: true })

    const far = await runPlannerTool(
      { ...base, addressSearch: fakeSearch([{ label: 'Far away', lat: 42.6, lng: -71.4 }]).search },
      'set_my_exact_address',
      { address: '1 Main St, Westford, MA' },
    )
    expect(far).toEqual({
      content: 'That address is far from your starting town. Change your town first.',
      isError: true,
    })

    const off = await runPlannerTool({ ...base, addressSearch: null }, 'set_my_exact_address', {
      address: '1 Main St, Westford',
    })
    expect(off).toEqual({ content: "Address search isn't switched on for this app.", isError: true })

    expect(await exactOf(meetupId, org)).toEqual({ lat: 35.01, lng: -80.01 })
  })

  it('needs a starting town, and only ever changes the caller', async () => {
    const meetupId = await meetupWithStart()
    const search = fakeSearch([{ label: '1 Main St, Westford, NC', lat: 35.0, lng: -80.0 }]).search
    const noTown = await runPlannerTool(
      { db, towns, meetupId, userId: ben.id, addressSearch: search },
      'set_my_exact_address',
      {
        address: '1 Main St, Westford',
      },
    )
    expect(noTown).toEqual({ content: 'Set your starting town first.', isError: true })
    expect(await exactOf(meetupId, org)).toEqual({ lat: null, lng: null })
  })

  it("shares the page's lookup cap, so the tool isn't a way around it", async () => {
    const { id: meetupId } = await as(pat).meetups.create({ title: 'Lunch' })
    await as(pat).meetups.setMyStart({ meetupId, townId: 1, maxMinutes: 45 })
    const { search, asked } = fakeSearch([{ label: '1 Main St, Westford, NC', lat: 35.0, lng: -80.0 }])
    const ctx = { db, towns, meetupId, userId: pat.id, addressSearch: search }
    const outcomes = []
    for (let i = 0; i < 31; i++) {
      outcomes.push(await runPlannerTool(ctx, 'set_my_exact_address', { address: '1 Main St, Westford' }))
    }
    expect(outcomes.slice(0, 30).every((o) => !o.isError)).toBe(true)
    expect(outcomes[30]).toEqual({ content: 'Too many lookups at once. Wait a moment and try again.', isError: true })
    expect(asked).toHaveLength(30)
  })

  it('lets the page replace an exact address that is already saved', async () => {
    const meetupId = await meetupWithStart()
    await as(org).meetups.setMyExactStart({ meetupId, lat: 35.01, lng: -80.01 })
    await as(org).meetups.setMyExactStart({ meetupId, lat: 35.2, lng: -79.9 })
    expect(await exactOf(meetupId, org)).toEqual({ lat: 35.2, lng: -79.9 })
  })
})
