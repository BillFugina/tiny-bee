import { TRPCError } from '@trpc/server'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { venueNeedsField } from '../../shared/schemas.js'
import type { Db } from '../db/client.js'
import { meetupMember, memberProfile } from '../db/schema.js'
import { requireMember } from './members.js'
import type { MyNeed } from './needs.js'
import { forgetCachedTrips } from './tripCache.js'

/**
 * A member's usual preferences, as the member (and their own agents) see them.
 * The exact start is only ever reported as saved or not: its point stays on
 * the server, like a meetup's exact start.
 */
export interface SavedPreferences {
  start: { townId: number; label: string } | null
  maxMinutes: number | null
  exactStart: boolean
  venueNeeds: MyNeed[]
}

type ProfileRow = typeof memberProfile.$inferSelect

/** The fields a meetup row and a profile row share. */
interface Prefs {
  startTownId: number | null
  startLabel: string | null
  startLat: number | null
  startLng: number | null
  maxMinutes: number | null
  exactLat: number | null
  exactLng: number | null
  venueNeeds: unknown
}

/** A stored list read defensively: anything malformed counts as no needs. */
function cleanNeeds(value: unknown): MyNeed[] {
  const parsed = venueNeedsField.safeParse(value)
  return parsed.success ? [...parsed.data].sort((a, b) => a.need.localeCompare(b.need)) : []
}

function present(row: ProfileRow): SavedPreferences {
  return {
    start: row.startTownId === null ? null : { townId: row.startTownId, label: row.startLabel ?? '' },
    maxMinutes: row.maxMinutes,
    exactStart: row.exactLat !== null,
    venueNeeds: cleanNeeds(row.venueNeeds),
  }
}

async function loadProfile(db: Db, userId: string): Promise<ProfileRow | undefined> {
  const [row] = await db.select().from(memberProfile).where(eq(memberProfile.userId, userId))
  return row
}

function memberWhere(meetupId: string, userId: string) {
  return and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, userId))
}

async function loadMemberPrefs(db: Db, meetupId: string, userId: string): Promise<Prefs | undefined> {
  const [row] = await db
    .select({
      startTownId: meetupMember.startTownId,
      startLabel: meetupMember.startLabel,
      startLat: meetupMember.startLat,
      startLng: meetupMember.startLng,
      maxMinutes: meetupMember.maxMinutes,
      exactLat: meetupMember.exactLat,
      exactLng: meetupMember.exactLng,
      venueNeeds: meetupMember.venueNeeds,
    })
    .from(meetupMember)
    .where(memberWhere(meetupId, userId))
  return row
}

/** Whether a meetup's settings are the same as the saved ones. */
function samePrefs(a: Prefs, b: Prefs): boolean {
  return (
    a.startTownId === b.startTownId &&
    a.maxMinutes === b.maxMinutes &&
    a.exactLat === b.exactLat &&
    a.exactLng === b.exactLng &&
    JSON.stringify(cleanNeeds(a.venueNeeds)) === JSON.stringify(cleanNeeds(b.venueNeeds))
  )
}

/** The values a profile writes onto a meetup row. Its start only when it has one. */
function fromProfile(row: ProfileRow) {
  const needs = { venueNeeds: cleanNeeds(row.venueNeeds) }
  if (row.startTownId === null) return needs
  return {
    ...needs,
    startTownId: row.startTownId,
    startLabel: row.startLabel,
    startLat: row.startLat,
    startLng: row.startLng,
    maxMinutes: row.maxMinutes,
    exactLat: row.exactLat,
    exactLng: row.exactLng,
  }
}

/** The caller's own saved preferences, or null when they haven't saved any. Nobody else's can be read. */
export async function myProfile(db: Db, userId: string): Promise<SavedPreferences | null> {
  const row = await loadProfile(db, userId)
  return row ? present(row) : null
}

/** The caller's saved preferences next to this meetup's: whether they match, and whether there's a start to save. */
export async function profileForMeetup(db: Db, meetupId: string, userId: string) {
  await requireMember(db, meetupId, userId)
  const [row, mine] = await Promise.all([loadProfile(db, userId), loadMemberPrefs(db, meetupId, userId)])
  return {
    saved: row ? present(row) : null,
    matchesSaved: !!row && !!mine && samePrefs(mine, row),
    canSave: mine?.startTownId != null,
  }
}

/**
 * Saves the caller's start, drive limit, exact start (or none) and venue needs
 * in this meetup as their usual, replacing what was saved. The meetup itself
 * doesn't change, and neither do other meetups they're already in.
 */
export async function saveProfileFromMeetup(db: Db, meetupId: string, userId: string) {
  await requireMember(db, meetupId, userId)
  const mine = await loadMemberPrefs(db, meetupId, userId)
  if (mine?.startTownId == null) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Set your starting point in this meetup first.' })
  }
  const values = {
    startTownId: mine.startTownId,
    startLabel: mine.startLabel,
    startLat: mine.startLat,
    startLng: mine.startLng,
    maxMinutes: mine.maxMinutes,
    exactLat: mine.exactLat,
    exactLng: mine.exactLng,
    venueNeeds: cleanNeeds(mine.venueNeeds),
  }
  const [saved] = await db
    .insert(memberProfile)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: memberProfile.userId, set: values })
    .returning()
  if (!saved) throw new Error('Upsert returned no row')
  return { saved: present(saved) }
}

/**
 * Fills a member's empty meetup settings from their saved preferences, right
 * after they start or join a meetup. Only an untouched row is filled, so it
 * never overwrites anything they've set. Best effort: a failure leaves them to
 * set things by hand, as without a profile.
 */
export async function fillFromProfile(db: Db, meetupId: string, userId: string): Promise<boolean> {
  try {
    const row = await loadProfile(db, userId)
    if (!row) return false
    const filled = await db
      .update(meetupMember)
      .set(fromProfile(row))
      .where(
        and(
          memberWhere(meetupId, userId),
          isNull(meetupMember.startTownId),
          sql`${meetupMember.venueNeeds} = '[]'::jsonb`,
        ),
      )
      .returning({ userId: meetupMember.userId })
    return filled.length > 0
  } catch (error) {
    console.error('[profile] could not fill a new member from saved preferences:', error)
    return false
  }
}

/**
 * Puts the caller's saved preferences on a meetup they're already in, replacing
 * what they set there. For meetups joined before they saved, or after changing
 * one meetup and wanting their usual back.
 */
export async function applyProfileToMeetup(db: Db, meetupId: string, userId: string) {
  await requireMember(db, meetupId, userId)
  const row = await loadProfile(db, userId)
  if (!row) {
    throw new TRPCError({ code: 'NOT_FOUND', message: "You haven't saved your usual preferences yet." })
  }
  const before = await loadMemberPrefs(db, meetupId, userId)
  await db.update(meetupMember).set(fromProfile(row)).where(memberWhere(meetupId, userId))
  const exactMoved =
    before && row.startTownId !== null && (before.exactLat !== row.exactLat || before.exactLng !== row.exactLng)
  if (exactMoved) await forgetCachedTrips(db, before)
  return { applied: present(row) }
}

/** Removes the saved exact start, keeping the rest. Meetups that already use it keep it until changed there. */
export async function forgetSavedExactStart(db: Db, userId: string) {
  await db.update(memberProfile).set({ exactLat: null, exactLng: null }).where(eq(memberProfile.userId, userId))
  return { exactStart: false }
}

/** Deletes the caller's saved preferences. Their meetups keep what they already have. */
export async function clearMyProfile(db: Db, userId: string) {
  await db.delete(memberProfile).where(eq(memberProfile.userId, userId))
  return { cleared: true }
}
