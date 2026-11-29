import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TIME_CHANGES_MAX } from '../shared/schemas.js'
import { createDb, type Db } from '../server/db/client.js'
import { calendarInvite, meetup, user } from '../server/db/schema.js'
import { CLAIM_LEASE_MS } from '../server/meetups/calendar.js'
import { EmailError, logOnlyEmail, type Email, type EmailSender } from '../server/email/email.js'
import { createTownDirectory } from '../server/places/directory.js'
import { appRouter } from '../server/routers/index.js'
import { createCallerFactory, type SessionUser } from '../server/trpc.js'
import { fixtureTowns } from './fixtures/towns.js'

const createCaller = createCallerFactory(appRouter)
const towns = createTownDirectory(fixtureTowns)
const ORIGIN = 'https://tiny-bee.example'
const HOUR = 60 * 60 * 1000

/** An email sender that keeps what it was given, and can be told to fail. */
function outbox() {
  const sent: Email[] = []
  let failWith: (() => Error) | null = null
  const sender: EmailSender = {
    delivers: true,
    async send(email) {
      if (failWith) throw failWith()
      sent.push(email)
    },
  }
  return {
    sender,
    sent,
    fail(make: (() => Error) | null) {
      failWith = make
    },
  }
}

// Runs only when a migrated database is available, like the other database tests.
const url = process.env.DATABASE_URL
describe.skipIf(!url)('calendar invites against Postgres', () => {
  const db = url ? createDb(url) : (undefined as unknown as Db)
  const newUser = (name: string): SessionUser => ({
    id: `test-${randomUUID()}`,
    email: `${randomUUID()}@example.com`,
    name,
  })
  const organizer = newUser('Org')
  const ana = newUser('Ana')
  const ben = newUser('Ben')
  const everyone = [organizer, ana, ben]

  beforeAll(async () => {
    await db.insert(user).values(everyone.map(({ id, email, name }) => ({ id, email, name })))
  })

  afterAll(async () => {
    await db.delete(user).where(
      inArray(
        user.id,
        everyone.map((u) => u.id),
      ),
    )
  })

  function callers(email: EmailSender = outbox().sender) {
    return (u: SessionUser) => createCaller({ db, user: u, towns, email, origin: ORIGIN })
  }

  const inADay = () => new Date(Date.now() + 24 * HOUR)
  const NY = 'America/New_York'

  /** Organizer, Ana and Ben, two diners shortlisted and voting open. */
  async function votingMeetup(as: ReturnType<typeof callers>, title = 'Dinner') {
    const { id: meetupId } = await as(organizer).meetups.create({ title })
    await as(ana).meetups.join({ meetupId })
    await as(ben).meetups.join({ meetupId })
    const west = await as(organizer).venues.addOwn({ meetupId, name: 'West Diner', townId: 1 })
    const mid = await as(ana).venues.addOwn({ meetupId, name: 'Mid Diner', townId: 2 })
    await as(organizer).vote.open({ meetupId, deadline: null })
    return { meetupId, west: west.id, mid: mid.id }
  }

  async function everyoneVotes(as: ReturnType<typeof callers>, meetupId: string, ranking: string[]) {
    for (const u of everyone) await as(u).vote.cast({ meetupId, ranking })
  }

  it('lets only the organizer set a time, and only in the future', async () => {
    const as = callers()
    const { id: meetupId } = await as(organizer).meetups.create({ title: 'Time test' })
    await as(ana).meetups.join({ meetupId })
    await expect(
      as(ana).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 120 }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      as(organizer).calendar.setTime({
        meetupId,
        startsAt: new Date(Date.now() - HOUR),
        timeZone: NY,
        durationMinutes: 120,
      }),
    ).rejects.toMatchObject({ message: 'Pick a time in the future.' })
    await expect(
      as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: 'Mars/Olympus', durationMinutes: 120 }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(
      as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 47 }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    const startsAt = inADay()
    await as(organizer).calendar.setTime({ meetupId, startsAt, timeZone: NY, durationMinutes: 90 })
    const status = await as(ana).vote.status({ meetupId })
    expect(status.when).toEqual({ startsAt, timeZone: NY, durationMinutes: 90 })
    expect(status.canSetTime).toBe(false)
    expect(await as(ana).calendar.mine({ meetupId })).toBeNull()
  })

  it('emails each member the invite once when the last ballot closes the vote', async () => {
    const box = outbox()
    const as = callers(box.sender)
    const { meetupId, west, mid } = await votingMeetup(as)
    const startsAt = inADay()
    await as(organizer).calendar.setTime({ meetupId, startsAt, timeZone: NY, durationMinutes: 120 })
    expect(box.sent).toHaveLength(0)

    await everyoneVotes(as, meetupId, [mid, west])
    expect((await as(organizer).vote.status({ meetupId })).phase).toBe('decided')
    expect(box.sent.map((e) => e.to).sort()).toEqual(everyone.map((u) => u.email).sort())
    for (const email of box.sent) {
      expect(email.subject).toContain('at Mid Diner')
      expect(email.text).toContain(`${ORIGIN}/m/${meetupId}`)
      expect(email.attachments?.[0]?.filename).toBe('meetup.ics')
      expect(email.attachments?.[0]?.content).toContain('SEQUENCE:1')
      expect(email.idempotencyKey).toMatch(new RegExp(`^calendar-${meetupId}-test-.+-1$`))
    }

    // Page loads and repeat calls send nothing more.
    await as(ana).vote.status({ meetupId })
    await as(ben).vote.status({ meetupId })
    expect(box.sent).toHaveLength(3)

    const mine = await as(ana).calendar.mine({ meetupId })
    expect(mine?.filename).toBe('meetup.ics')
    expect(mine?.ics).toContain(`UID:meetup-${meetupId}@tiny-bee.example`)
    expect(mine?.ics.replace(/\r\n /g, '')).toContain('LOCATION:Mid Diner\\, Midway\\, NC')
    expect(mine?.googleUrl).toMatch(/^https:\/\/calendar\.google\.com\/calendar\/render\?/)
  })

  it('sends an update with a higher sequence when the time changes', async () => {
    const box = outbox()
    const as = callers(box.sender)
    const { meetupId, west, mid } = await votingMeetup(as, 'Update test')
    await as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 120 })
    await everyoneVotes(as, meetupId, [west, mid])
    expect(box.sent).toHaveLength(3)

    await as(organizer).calendar.setTime({
      meetupId,
      startsAt: new Date(Date.now() + 48 * HOUR),
      timeZone: NY,
      durationMinutes: 180,
    })
    const updates = box.sent.slice(3)
    expect(updates).toHaveLength(3)
    for (const email of updates) {
      expect(email.subject.startsWith('Updated: ')).toBe(true)
      expect(email.attachments?.[0]?.content).toContain('SEQUENCE:2')
    }
  })

  it('waits for a time when the vote closes without one', async () => {
    const box = outbox()
    const as = callers(box.sender)
    const { meetupId, west, mid } = await votingMeetup(as, 'No time yet')
    await everyoneVotes(as, meetupId, [west, mid])
    await as(ana).vote.status({ meetupId })
    expect(box.sent).toHaveLength(0)
    expect(await as(ana).calendar.mine({ meetupId })).toBeNull()

    await as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 60 })
    expect(box.sent).toHaveLength(3)
    expect(box.sent.every((e) => !e.subject.startsWith('Updated'))).toBe(true)
  })

  it('tries a failed send again later, but not an address that was refused', async () => {
    const box = outbox()
    const as = callers(box.sender)
    const { meetupId, west, mid } = await votingMeetup(as, 'Failure test')
    await as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 120 })

    box.fail(() => new EmailError('Resend is down', 503))
    await everyoneVotes(as, meetupId, [west, mid])
    expect(box.sent).toHaveLength(0)
    expect(await db.select().from(calendarInvite).where(eq(calendarInvite.meetupId, meetupId))).toHaveLength(0)

    box.fail(() => new EmailError('Bad address', 422))
    await as(ana).vote.status({ meetupId })
    expect(await db.select().from(calendarInvite).where(eq(calendarInvite.meetupId, meetupId))).toHaveLength(3)

    box.fail(null)
    await as(ana).vote.status({ meetupId })
    expect(box.sent).toHaveLength(0)
  })

  it('counts an invite Resend already had as sent', async () => {
    const box = outbox()
    const as = callers(box.sender)
    const { meetupId, west, mid } = await votingMeetup(as, 'Repeat key')
    await as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 120 })
    box.fail(() => new EmailError('Idempotency key already used', 409, 'invalid_idempotent_request'))
    await everyoneVotes(as, meetupId, [west, mid])
    box.fail(null)
    await as(ana).vote.status({ meetupId })
    expect(box.sent).toHaveLength(0)
    const rows = await db
      .select()
      .from(calendarInvite)
      .where(and(eq(calendarInvite.meetupId, meetupId), eq(calendarInvite.sequence, 1)))
    expect(rows).toHaveLength(3)
    expect(rows.every((r) => r.sentSequence === 1 && r.claimedAt === null)).toBe(true)
  })

  it('tries again when Resend is still busy with the same key', async () => {
    const box = outbox()
    const as = callers(box.sender)
    const { meetupId, west, mid } = await votingMeetup(as, 'Busy key')
    await as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 120 })
    box.fail(() => new EmailError('Request in progress', 409, 'concurrent_idempotent_requests'))
    await everyoneVotes(as, meetupId, [west, mid])
    expect(await db.select().from(calendarInvite).where(eq(calendarInvite.meetupId, meetupId))).toHaveLength(0)
    box.fail(null)
    await as(ana).vote.status({ meetupId })
    expect(box.sent).toHaveLength(3)
  })

  it('takes over a claim whose request died mid-send, but not a live one', async () => {
    const box = outbox()
    const as = callers(box.sender)
    const { meetupId, west, mid } = await votingMeetup(as, 'Dead claim')
    // The vote closes with no time yet, so nothing is due.
    await everyoneVotes(as, meetupId, [west, mid])
    // A request claimed Ana and Ben for version 1 and stopped before sending:
    // Ana's claim is old, Ben's is fresh (that request may still be running).
    await db
      .update(meetup)
      .set({ startsAt: inADay(), timeZone: NY, calendarSequence: 1 })
      .where(eq(meetup.id, meetupId))
    const stale = new Date(Date.now() - CLAIM_LEASE_MS - 60_000)
    await db.insert(calendarInvite).values([
      { meetupId, userId: ana.id, sequence: 1, claimedAt: stale },
      { meetupId, userId: ben.id, sequence: 1, claimedAt: new Date() },
    ])

    await as(organizer).vote.status({ meetupId })
    expect(box.sent.map((e) => e.to).sort()).toEqual([organizer.email, ana.email].sort())
    expect(box.sent.every((e) => !e.subject.startsWith('Updated'))).toBe(true)
    const rows = await db.select().from(calendarInvite).where(eq(calendarInvite.meetupId, meetupId))
    const byUser = new Map(rows.map((r) => [r.userId, r]))
    expect(byUser.get(ana.id)).toMatchObject({ sentSequence: 1, claimedAt: null })
    expect(byUser.get(ben.id)?.sentSequence).toBeNull()
    expect(byUser.get(ben.id)?.claimedAt).not.toBeNull()
  })

  it('sends nothing, and keeps nothing, while email only goes to the log', async () => {
    const as = callers(logOnlyEmail)
    const { meetupId, west, mid } = await votingMeetup(as, 'Log only')
    await as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 120 })
    await everyoneVotes(as, meetupId, [west, mid])
    expect(await db.select().from(calendarInvite).where(eq(calendarInvite.meetupId, meetupId))).toHaveLength(0)
    // The download still works.
    expect((await as(ben).calendar.mine({ meetupId }))?.ics).toContain('BEGIN:VEVENT')
  })

  it('caps how often the time can be set', async () => {
    const as = callers()
    const { id: meetupId } = await as(organizer).meetups.create({ title: 'Cap test' })
    await db.update(meetup).set({ calendarSequence: TIME_CHANGES_MAX }).where(eq(meetup.id, meetupId))
    await expect(
      as(organizer).calendar.setTime({ meetupId, startsAt: inADay(), timeZone: NY, durationMinutes: 120 }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })
})
