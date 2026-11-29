import { TRPCError } from '@trpc/server'
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm'
import type { TravelTimeProvider } from '../../domain/index.js'
import { TIME_CHANGES_MAX, type SetMeetupTimeInput } from '../../shared/schemas.js'
import { buildIcs, directionsUrl, googleCalendarUrl, type CalendarEvent } from '../calendar/ics.js'
import type { Db } from '../db/client.js'
import { calendarInvite, meetup, meetupMember, user } from '../db/schema.js'
import { EmailError, type EmailSender } from '../email/email.js'
import { calendarInviteEmail } from '../email/messages.js'
import { afterResponse } from '../live/live.js'
import { requireMember, requireOrganizer } from './members.js'
import { listItems } from './shortlist.js'
import { driveMinutesTo } from './venues.js'

/**
 * Calendar invites for a decided meetup. Once the vote has a winner and the
 * organizer has set a time, every member is emailed an .ics file for the
 * winning place, with their own drive and a directions link, and the meetup
 * page offers the same file to download. Setting a new time sends everyone an
 * update with the same UID and a higher SEQUENCE, so calendars move the event
 * instead of adding a second one.
 */

/** Organizer only. Sets or changes when the group meets. */
export async function setMeetupTime(db: Db, input: SetMeetupTimeInput, userId: string, now = new Date()) {
  await requireOrganizer(db, input.meetupId, userId)
  if (input.startsAt.getTime() <= now.getTime()) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a time in the future.' })
  }
  const [saved] = await db
    .update(meetup)
    .set({
      startsAt: input.startsAt,
      timeZone: input.timeZone,
      durationMinutes: input.durationMinutes,
      calendarSequence: sql`${meetup.calendarSequence} + 1`,
    })
    .where(and(eq(meetup.id, input.meetupId), lt(meetup.calendarSequence, TIME_CHANGES_MAX)))
    .returning({ id: meetup.id })
  if (!saved) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `The time can be set ${TIME_CHANGES_MAX} times at most, so members aren't flooded with updates.`,
    })
  }
  return { saved: true }
}

/** The meetup's time, for the vote status. Null until the organizer sets one. */
export function meetupWhen(row: { startsAt: Date | null; timeZone: string | null; durationMinutes: number }) {
  if (!row.startsAt || !row.timeZone) return null
  return { startsAt: row.startsAt, timeZone: row.timeZone, durationMinutes: row.durationMinutes }
}

interface DecidedPlan {
  meetupId: string
  title: string
  sequence: number
  start: Date
  end: Date
  timeZone: string
  place: { id: string; name: string; location: string; lat: number; lng: number }
}

/** The decided place and time, or null while either is missing. */
async function decidedPlan(db: Db, meetupId: string): Promise<DecidedPlan | null> {
  const [row] = await db
    .select({
      title: meetup.title,
      phase: meetup.phase,
      result: meetup.result,
      startsAt: meetup.startsAt,
      timeZone: meetup.timeZone,
      durationMinutes: meetup.durationMinutes,
      sequence: meetup.calendarSequence,
    })
    .from(meetup)
    .where(eq(meetup.id, meetupId))
  if (!row || row.phase !== 'decided' || !row.result?.winner || !row.startsAt || !row.timeZone) return null
  const winner = (await listItems(db, meetupId)).find((item) => item.id === row.result!.winner)
  if (!winner) return null
  const name = winner.kind === 'venue' && winner.venueName ? winner.venueName : winner.label
  const location =
    winner.kind === 'venue'
      ? [winner.venueName, winner.venueAddress ?? winner.venueTown].filter(Boolean).join(', ')
      : winner.label
  return {
    meetupId,
    title: row.title,
    sequence: row.sequence,
    start: row.startsAt,
    end: new Date(row.startsAt.getTime() + row.durationMinutes * 60_000),
    timeZone: row.timeZone,
    place: { id: winner.id, name, location, lat: winner.lat, lng: winner.lng },
  }
}

/** "Saturday, Dec 5, 7:00 PM EST", in the meetup's own time zone. */
export function formatWhen(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  }).format(date)
}

function driveLine(minutes: number | undefined, from: string | null, estimated: boolean): string | null {
  if (minutes === undefined) return null
  const amount = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
  const place = from ? ` from ${from}` : ''
  return `${estimated ? 'Roughly' : 'About'} ${amount} by car${place}.`
}

function uidHost(origin: string | null | undefined): string {
  try {
    return origin ? new URL(origin).hostname : 'tiny-bee'
  } catch {
    return 'tiny-bee'
  }
}

function eventFor(
  plan: DecidedPlan,
  origin: string | null | undefined,
  drive: string | null,
  stamp: Date,
): CalendarEvent {
  const url = origin ? `${origin}/m/${plan.meetupId}` : null
  const description = [
    `The group picked ${plan.place.name} on tiny-bee.`,
    ...(drive ? [drive] : []),
    `Directions: ${directionsUrl(plan.place)}`,
    ...(url ? [`The meetup: ${url}`] : []),
  ].join('\n')
  return {
    uid: `meetup-${plan.meetupId}@${uidHost(origin)}`,
    sequence: plan.sequence,
    start: plan.start,
    end: plan.end,
    summary: plan.title,
    location: plan.place.location,
    description,
    url,
    geo: { lat: plan.place.lat, lng: plan.place.lng },
    stamp,
  }
}

/** This member's own calendar file and Google Calendar link, or null until the place and time are both set. */
export async function myCalendar(db: Db, deps: CalendarDeps, meetupId: string, userId: string, now = new Date()) {
  await requireMember(db, meetupId, userId)
  const plan = await decidedPlan(db, meetupId)
  if (!plan) return null
  const [me] = await db
    .select({ startLabel: meetupMember.startLabel })
    .from(meetupMember)
    .where(and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, userId)))
  const drives = await driveMinutesTo(db, meetupId, plan.place, deps.travelTimes)
  const event = eventFor(
    plan,
    deps.origin,
    driveLine(drives.minutes.get(userId), me?.startLabel ?? null, drives.estimated),
    now,
  )
  return { ics: buildIcs(event), filename: 'meetup.ics', googleUrl: googleCalendarUrl(event) }
}

/**
 * Emails each member the invite they haven't had yet: the first one once the
 * meetup is decided and timed, and an update after the time changes. Safe to
 * call often and from several requests at once: a member's row is claimed
 * before their email goes out, and a send that fails gives the row back so a
 * later call tries again. Does nothing when email only goes to the log, so
 * turning on a key later still sends everyone their invite.
 */
export async function deliverCalendarInvites(db: Db, deps: CalendarDeps, meetupId: string): Promise<number> {
  const { email, origin } = deps
  if (!email?.delivers || !origin) return 0
  const plan = await decidedPlan(db, meetupId)
  if (!plan) return 0

  const due = await db
    .select({
      userId: meetupMember.userId,
      email: user.email,
      startLabel: meetupMember.startLabel,
      sentSequence: calendarInvite.sequence,
    })
    .from(meetupMember)
    .innerJoin(user, eq(user.id, meetupMember.userId))
    .leftJoin(
      calendarInvite,
      and(eq(calendarInvite.meetupId, meetupMember.meetupId), eq(calendarInvite.userId, meetupMember.userId)),
    )
    .where(
      and(
        eq(meetupMember.meetupId, meetupId),
        or(isNull(calendarInvite.sequence), lt(calendarInvite.sequence, plan.sequence)),
      ),
    )
  if (due.length === 0) return 0

  const claimed: typeof due = []
  for (const member of due) {
    const [row] = await db
      .insert(calendarInvite)
      .values({ meetupId, userId: member.userId, sequence: plan.sequence })
      .onConflictDoUpdate({
        target: [calendarInvite.meetupId, calendarInvite.userId],
        set: { sequence: plan.sequence, sentAt: new Date() },
        setWhere: lt(calendarInvite.sequence, plan.sequence),
      })
      .returning({ userId: calendarInvite.userId })
    if (row) claimed.push(member)
  }
  if (claimed.length === 0) return 0

  let drives: Awaited<ReturnType<typeof driveMinutesTo>> = { minutes: new Map(), estimated: true }
  try {
    drives = await driveMinutesTo(db, meetupId, plan.place, deps.travelTimes)
  } catch (error) {
    console.error(`[calendar] drive times for meetup ${meetupId} failed, sending without them:`, error)
  }

  const when = formatWhen(plan.start, plan.timeZone)
  const url = `${origin}/m/${meetupId}`
  const stamp = new Date()
  let sent = 0
  for (const member of claimed) {
    const drive = driveLine(drives.minutes.get(member.userId), member.startLabel, drives.estimated)
    const event = eventFor(plan, origin, drive, stamp)
    try {
      await email.send(
        calendarInviteEmail({
          to: member.email,
          title: plan.title,
          place: plan.place.name,
          when,
          drive,
          directionsUrl: directionsUrl(plan.place),
          url,
          ics: buildIcs(event),
          update: member.sentSequence !== null,
          // The same key for the same member and time, so a retry within a day can't send twice.
          idempotencyKey: `calendar-${meetupId}-${member.userId}-${plan.sequence}`,
        }),
      )
      sent++
    } catch (error) {
      // 409: Resend has already had this key, so this invite went out on an earlier try.
      if (error instanceof EmailError && error.status === 409) {
        sent++
        continue
      }
      console.error(`[calendar] could not email an invite for meetup ${meetupId}:`, error)
      // Only a failure that may pass (rate limit, outage, network) is tried again
      // later. A refused address keeps its row, so it isn't retried on every page load.
      if (mayPass(error)) await giveBack(db, meetupId, member.userId, plan.sequence, member.sentSequence)
    }
  }
  return sent
}

function mayPass(error: unknown): boolean {
  if (!(error instanceof EmailError) || error.status === undefined) return true
  return error.status === 429 || error.status >= 500
}

export interface CalendarDeps {
  email?: EmailSender | undefined
  origin?: string | null | undefined
  travelTimes?: TravelTimeProvider | null | undefined
}

/**
 * Sends any invites that are due without holding up the response (Vercel's
 * waitUntil), and never fails the request that triggered it.
 */
export function sendCalendarInvitesLater(db: Db, deps: CalendarDeps, meetupId: string): Promise<void> {
  return afterResponse(
    deliverCalendarInvites(db, deps, meetupId).then(
      () => undefined,
      (error) => console.error(`[calendar] sending invites for meetup ${meetupId} failed:`, error),
    ),
  )
}

/** Puts a failed claim back the way it was, unless a newer time has claimed the row since. */
async function giveBack(db: Db, meetupId: string, userId: string, claimed: number, previous: number | null) {
  const mine = and(
    eq(calendarInvite.meetupId, meetupId),
    eq(calendarInvite.userId, userId),
    eq(calendarInvite.sequence, claimed),
  )
  if (previous === null) await db.delete(calendarInvite).where(mine)
  else await db.update(calendarInvite).set({ sequence: previous }).where(mine)
}
