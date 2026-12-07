import { TRPCError } from '@trpc/server'
import { and, count, desc, eq, sql } from 'drizzle-orm'
import {
  distanceKm,
  estimatedTravelTimes,
  findFairAreas,
  geometricMedian,
  type FairAreas,
  type Traveler,
  type TravelTimeProvider,
} from '../../domain/index.js'
import type { Db } from '../db/client.js'
import { meetup, meetupMember, user } from '../db/schema.js'
import { EXACT_START_RADIUS_KM, roundExactStart, type AddressSearch } from '../places/address.js'
import { townLabel, type TownDirectory } from '../places/directory.js'
import { findMembership, getMeetupState, hasStart, listMembers, requireMember } from './members.js'
import { fillFromProfile } from './profile.js'
import { forgetCachedTrips } from './tripCache.js'

/** How many ranked areas the meetup page shows. */
const AREAS_SHOWN = 5
/** Room around the group, in km, when collecting towns to consider. */
const SEARCH_MARGIN_KM = 50

export async function createMeetup(db: Db, input: { title: string }, userId: string) {
  const [created] = await db
    .insert(meetup)
    .values({ title: input.title, organizerId: userId })
    .returning({ id: meetup.id, title: meetup.title, createdAt: meetup.createdAt })
  if (!created) throw new Error('Insert returned no row')
  // neon-http has no interactive transactions; a failed second insert leaves
  // a meetup with no member row, which listMine ignores.
  await db.insert(meetupMember).values({ meetupId: created.id, userId, role: 'organizer' })
  await fillFromProfile(db, created.id, userId)
  return created
}

export function listMyMeetups(db: Db, userId: string) {
  return db
    .select({
      id: meetup.id,
      title: meetup.title,
      role: meetupMember.role,
      phase: meetup.phase,
      createdAt: meetup.createdAt,
      memberCount:
        sql<number>`(select count(*) from meetup_member as others where others.meetup_id = ${meetup.id})`.mapWith(
          Number,
        ),
    })
    .from(meetupMember)
    .innerJoin(meetup, eq(meetup.id, meetupMember.meetupId))
    .where(eq(meetupMember.userId, userId))
    .orderBy(desc(meetup.createdAt))
}

/** What someone signed in with the invite link sees before joining. An email-like organizer name is left out, as in {@link invitePreview}. */
export async function previewMeetup(db: Db, meetupId: string, userId: string) {
  const [found] = await db
    .select({ id: meetup.id, title: meetup.title, organizer: user.name })
    .from(meetup)
    .innerJoin(user, eq(user.id, meetup.organizerId))
    .where(eq(meetup.id, meetupId))
  if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: 'That meetup does not exist.' })
  const [members] = await db.select({ n: count() }).from(meetupMember).where(eq(meetupMember.meetupId, meetupId))
  const isMember = (await findMembership(db, meetupId, userId)) !== undefined
  return { ...found, organizer: publicName(found.organizer), memberCount: members?.n ?? 0, isMember }
}

/**
 * What anyone holding the invite link sees before signing in: the meetup's
 * title and the organizer's display name, nothing about members or places.
 * The link's random id is what grants this. A name that is really an email
 * address (sign-up falls back to the email when no name is given) is left out.
 */
export async function invitePreview(db: Db, meetupId: string) {
  const [found] = await db
    .select({ title: meetup.title, organizer: user.name })
    .from(meetup)
    .innerJoin(user, eq(user.id, meetup.organizerId))
    .where(eq(meetup.id, meetupId))
  if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: 'That meetup does not exist.' })
  return { title: found.title, organizer: publicName(found.organizer) }
}

/** A display name safe to show signed-out visitors, or null when it's blank or looks like an email. */
export function publicName(name: string): string | null {
  const trimmed = name.trim()
  return trimmed === '' || trimmed.includes('@') ? null : trimmed
}

export async function joinMeetup(db: Db, meetupId: string, userId: string) {
  const [found] = await db.select({ id: meetup.id }).from(meetup).where(eq(meetup.id, meetupId))
  if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: 'That meetup does not exist.' })
  const inserted = await db
    .insert(meetupMember)
    .values({ meetupId, userId, role: 'member' })
    .onConflictDoNothing()
    .returning({ userId: meetupMember.userId })
  // Only a first join fills in saved preferences; joining again changes nothing.
  if (inserted.length > 0) await fillFromProfile(db, meetupId, userId)
  return { joined: true }
}

/** The meetup page: members and where each starts. Members only. */
export async function getMeetup(db: Db, meetupId: string, userId: string) {
  await requireMember(db, meetupId, userId)
  const state = await getMeetupState(db, meetupId)
  const members = await listMembers(db, meetupId)
  const mine = members.find((m) => m.userId === userId)
  return {
    id: state.id,
    title: state.title,
    phase: state.phase,
    /** Whether drive times start from your own exact address. Only ever about the caller. */
    myExactStart: mine?.exactLat != null,
    members: members.map((m) => ({
      userId: m.userId,
      name: m.name,
      role: m.role,
      isMe: m.userId === userId,
      start: m.startTownId === null ? null : { townId: m.startTownId, label: m.startLabel ?? '' },
      maxMinutes: m.maxMinutes,
    })),
  }
}

export async function setMyStart(
  db: Db,
  towns: TownDirectory,
  input: { meetupId: string; townId: number; maxMinutes: number },
  userId: string,
) {
  await requireMember(db, input.meetupId, userId)
  const town = towns.get(input.townId)
  if (!town) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a town from the list.' })
  const mine = memberWhere(input.meetupId, userId)
  const [before] = await db
    .select({ townId: meetupMember.startTownId, exactLat: meetupMember.exactLat, exactLng: meetupMember.exactLng })
    .from(meetupMember)
    .where(mine)
  // An exact start belongs to the town it was picked near: a new town drops it.
  const sameTown = before?.townId === town.id
  const keepExact = (column: typeof meetupMember.exactLat | typeof meetupMember.exactLng) =>
    sql`case when ${meetupMember.startTownId} = ${town.id} then ${column} else null end`
  await db
    .update(meetupMember)
    .set({
      startTownId: town.id,
      startLabel: townLabel(town),
      startLat: town.lat,
      startLng: town.lng,
      maxMinutes: input.maxMinutes,
      exactLat: keepExact(meetupMember.exactLat),
      exactLng: keepExact(meetupMember.exactLng),
    })
    .where(mine)
  if (!sameTown) await forgetCachedTrips(db, before)
  return { label: townLabel(town), maxMinutes: input.maxMinutes }
}

function memberWhere(meetupId: string, userId: string) {
  return and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, userId))
}

/** The caller's own start, or a clear error when they haven't set a town yet. */
async function requireMyStart(db: Db, meetupId: string, userId: string) {
  await requireMember(db, meetupId, userId)
  const [row] = await db
    .select({
      lat: meetupMember.startLat,
      lng: meetupMember.startLng,
      exactLat: meetupMember.exactLat,
      exactLng: meetupMember.exactLng,
    })
    .from(meetupMember)
    .where(memberWhere(meetupId, userId))
  if (row?.lat == null || row.lng == null) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Set your starting town first.' })
  }
  return { town: { lat: row.lat, lng: row.lng }, exactLat: row.exactLat, exactLng: row.exactLng }
}

/** Addresses near the caller's starting town, for picking an exact start. Only the caller sees them. */
export async function suggestAddresses(
  db: Db,
  search: AddressSearch | null | undefined,
  allow: (userId: string) => boolean,
  input: { meetupId: string; q: string },
  userId: string,
) {
  const { town } = await requireMyStart(db, input.meetupId, userId)
  if (!search) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "Address search isn't switched on for this app." })
  }
  if (!allow(userId)) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many lookups at once. Wait a moment and try again.',
    })
  }
  try {
    const found = await search.suggest(input.q, town)
    return found.map((s, i) => ({ id: String(i), label: s.label, lat: s.lat, lng: s.lng }))
  } catch (error) {
    console.error('[address] lookup failed:', error)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: "Address search isn't working right now." })
  }
}

/** Saves the caller's exact start: rounded to about 100 m, and only near their own town. */
export async function setMyExactStart(db: Db, input: { meetupId: string; lat: number; lng: number }, userId: string) {
  const before = await requireMyStart(db, input.meetupId, userId)
  const point = roundExactStart(input)
  if (distanceKm(before.town, point) > EXACT_START_RADIUS_KM) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'That address is far from your starting town. Change your town first.',
    })
  }
  await db
    .update(meetupMember)
    .set({ exactLat: point.lat, exactLng: point.lng })
    .where(memberWhere(input.meetupId, userId))
  if (before.exactLat !== point.lat || before.exactLng !== point.lng) await forgetCachedTrips(db, before)
  return { exactStart: true }
}

/**
 * Looks up a typed address near the caller's town and saves the best match as
 * their exact start, for the planner and agents. Only the rounded point is
 * kept; the matched label goes back so the member can check it was the right place.
 */
export async function setMyExactAddress(
  db: Db,
  search: AddressSearch | null | undefined,
  allow: (userId: string) => boolean,
  input: { meetupId: string; address: string },
  userId: string,
) {
  const { town } = await requireMyStart(db, input.meetupId, userId)
  if (!search) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "Address search isn't switched on for this app." })
  }
  if (!allow(userId)) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many lookups at once. Wait a moment and try again.',
    })
  }
  let found: Awaited<ReturnType<AddressSearch['suggest']>>
  try {
    found = await search.suggest(input.address, town)
  } catch (error) {
    console.error('[address] lookup failed:', error)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: "Address search isn't working right now." })
  }
  const best = found.find((s) => distanceKm(town, s) <= EXACT_START_RADIUS_KM)
  if (!best) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: found.length
        ? 'That address is far from your starting town. Change your town first.'
        : 'No address matches that near your starting town.',
    })
  }
  await setMyExactStart(db, { meetupId: input.meetupId, lat: best.lat, lng: best.lng }, userId)
  return { exactStart: true, matched: best.label }
}

/** Removes the caller's exact start, so drive times go back to their town. */
export async function clearMyExactStart(db: Db, meetupId: string, userId: string) {
  await requireMember(db, meetupId, userId)
  const [before] = await db
    .select({ exactLat: meetupMember.exactLat, exactLng: meetupMember.exactLng })
    .from(meetupMember)
    .where(memberWhere(meetupId, userId))
  await db.update(meetupMember).set({ exactLat: null, exactLng: null }).where(memberWhere(meetupId, userId))
  await forgetCachedTrips(db, before)
  return { exactStart: false }
}

/**
 * The fairest places to meet, from everyone who has set a start. With a
 * routing provider the finalists are scored on real drive times; without one,
 * or if it fails, on estimates from straight-line distance, and `estimated`
 * says which the caller got.
 */
export async function fairAreas(
  db: Db,
  towns: TownDirectory,
  input: { meetupId: string; averageWeight: number },
  userId: string,
  travelTimes?: TravelTimeProvider | null,
) {
  await requireMember(db, input.meetupId, userId)
  const computed = await computeFairAreas(db, towns, input, travelTimes)
  const { members, ready, waitingOn } = computed
  const names = new Map(members.map((m) => [m.userId, m.name]))

  if (!computed.result) {
    return { estimated: true, ready: ready.length, waitingOn, areas: [], closestMisses: [] }
  }
  const { result, estimated } = computed

  const present = (area: FairAreas['areas'][number]) => ({
    id: area.candidate.id,
    name: area.candidate.name,
    isMidpoint: area.candidate.source === 'median',
    lat: area.candidate.lat,
    lng: area.candidate.lng,
    longest: Math.round(area.longest),
    average: Math.round(area.average),
    overLimitCount: area.overLimitCount,
    times: area.times.map((t) => ({
      name: names.get(t.memberId) ?? 'Someone',
      isMe: t.memberId === userId,
      minutes: Math.round(t.minutes),
      maxMinutes: t.maxMinutes,
    })),
  })

  return {
    estimated,
    ready: ready.length,
    waitingOn,
    areas: result.areas.slice(0, AREAS_SHOWN).map(present),
    closestMisses: result.areas.length === 0 ? result.overLimit.slice(0, 3).map(present) : [],
  }
}

/**
 * The ranked areas for a meetup, and the people and routes behind them. Callers
 * check membership first. result is undefined until two members have a start.
 */
export async function computeFairAreas(
  db: Db,
  towns: TownDirectory,
  input: { meetupId: string; averageWeight: number },
  travelTimes?: TravelTimeProvider | null,
) {
  const members = await listMembers(db, input.meetupId)
  const ready = members.filter(hasStart)
  const waitingOn = members.filter((m) => !hasStart(m)).map((m) => m.name)
  if (ready.length < 2)
    return { members, ready, waitingOn, travelers: [], withExact: [], result: undefined, estimated: true }

  // Everyone's town shapes the candidates; an exact start only changes real drive times.
  const travelers: Traveler[] = ready.map((m) => ({
    memberId: m.userId,
    origin: { lat: m.startLat, lng: m.startLng },
    maxMinutes: m.maxMinutes,
  }))
  const withExact: Traveler[] = ready.map((m, i) =>
    m.exactLat != null && m.exactLng != null
      ? { ...travelers[i]!, routeOrigin: { lat: m.exactLat, lng: m.exactLng } }
      : travelers[i]!,
  )
  const center = geometricMedian(travelers.map((t) => t.origin))
  const reach = Math.max(...travelers.map((t) => distanceKm(center, t.origin))) + SEARCH_MARGIN_KM
  const places = towns
    .near(center, reach)
    .map((t) => ({ id: String(t.id), name: townLabel(t), lat: t.lat, lng: t.lng }))

  const find = (provider: TravelTimeProvider, who: Traveler[]) =>
    findFairAreas({ travelers: who, places, travelTimes: provider, averageWeight: input.averageWeight })
  let result: FairAreas | undefined
  let estimated = true
  if (travelTimes) {
    try {
      result = await find(travelTimes, withExact)
      estimated = false
    } catch (error) {
      // A routing outage or a spent quota shouldn't take the page down: fall back to estimates.
      console.error('[routing] real drive times failed, using estimates:', error)
    }
  }
  // Estimates come from straight-line distance, which would let others work an exact
  // start back from the minutes shown, so they always start from the town.
  result ??= await find(estimatedTravelTimes(), travelers)
  return { members, ready, waitingOn, travelers, withExact, result, estimated }
}
