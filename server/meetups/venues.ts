import { TRPCError } from '@trpc/server'
import { sql } from 'drizzle-orm'
import {
  estimatedTravelTimes,
  fit,
  pruneCandidates,
  rankVenues,
  scoreCandidates,
  searchSpots,
  spacedPicks,
  type Candidate,
  type FairAreas,
  type LatLng,
  type Traveler,
  type TravelTimeProvider,
  type VenueFacts,
} from '../../domain/index.js'
import { VENUE_PAGE, type VenueKind, type VenueNeed } from '../../shared/schemas.js'
import type { Db } from '../db/client.js'
import { shortlistItem } from '../db/schema.js'
import type { VenueTools } from '../places/configuredVenues.js'
import { townLabel, type Town, type TownDirectory } from '../places/directory.js'
import { rateLimiter } from '../places/address.js'
import { readVenueToken, signVenue, type SignedVenue } from '../places/venueToken.js'
import { KIND_CATEGORIES, NEED_CONDITIONS, type FoundVenue, type VenueSearch } from '../places/venues.js'
import { computeFairAreas } from './meetups.js'
import { hasStart, listMembers, requireMember } from './members.js'
import { loadGroupNeeds, myVenueNeeds } from './needs.js'
import { explainNoSlot, insertWithSlot, isUniqueViolation, listItems, requirePlanning } from './shortlist.js'

/** How many of the fairest areas the venue search looks in. */
const AREAS_SEARCHED = 3
/**
 * Each area is searched at five spots (its center and a point this many km
 * north, east, south and west) so the results cover the whole town, not just
 * the blocks nearest its center.
 */
const SPOT_OFFSET_KM = 5
/** How far around each spot to look, in km. Together the spots reach about 9 km out. */
const SPOT_RADIUS_KM = 4
/**
 * Places asked for per spot: 20 is one Geoapify credit, so an area costs five.
 * It's the same however many are shown, so "Show more" never changes the pool.
 */
const PER_SPOT = 20
/** Places picked for real drive times sit at least this far apart when the town allows it. */
const MIN_GAP_KM = 1.5
/** With fewer matches than this after the must-have filter, look again without it. */
const ENOUGH_FILTERED = 6
/** Venues per page that get real drive times, picked by estimates first. */
const REAL_TIMES_PER_PAGE = 12
/** A venue belongs to the nearest town within this many km. */
const TOWN_RADIUS_KM = 25

type Allow = (userId: string) => boolean

/** Searches cost Geoapify credits, so each member gets a modest number a minute. */
const venueLookups = rateLimiter({ limit: 12, windowMs: 60_000 })
const defaultAllow: Allow = (userId) => venueLookups.take(userId)

function needSearch(tools: VenueTools | null | undefined): { search: VenueSearch; secret: string } {
  if (!tools?.search) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: "Venue search isn't switched on for this app. You can still add a place by name.",
    })
  }
  return { search: tools.search, secret: tools.secret }
}

function limit(allow: Allow, userId: string) {
  if (!allow(userId)) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many searches at once. Wait a moment and try again.',
    })
  }
}

function nearestTown(towns: TownDirectory, point: LatLng): Town | undefined {
  return towns.near(point, TOWN_RADIUS_KM)[0]
}

/**
 * Real venues of one kind in the fairest few areas, each with everyone's drive
 * time to it. Every member's private must-haves filter the list together and
 * nice-to-haves move places up; what comes back never says whose need did what.
 */
export async function searchVenues(
  db: Db,
  towns: TownDirectory,
  tools: VenueTools | null | undefined,
  travelTimes: TravelTimeProvider | null | undefined,
  input: { meetupId: string; kind: VenueKind; averageWeight: number; limit: number },
  userId: string,
  allow: Allow = defaultAllow,
) {
  await requireMember(db, input.meetupId, userId)
  const { search, secret } = needSearch(tools)
  const computed = await computeFairAreas(db, towns, input, travelTimes)
  if (!computed.result) {
    return {
      ready: computed.ready.length,
      searchedAreas: [],
      nearHalfway: false,
      estimated: true,
      more: false,
      venues: [],
    }
  }
  limit(allow, userId)
  const areas = pickAreas(computed.result)
  const [group, mine, listed] = await Promise.all([
    loadGroupNeeds(db, input.meetupId),
    myVenueNeeds(db, input.meetupId, userId),
    listItems(db, input.meetupId),
  ])
  const conditions = [...group.must].flatMap((need) => {
    const c = NEED_CONDITIONS[need as keyof typeof NEED_CONDITIONS]
    return c ? [c] : []
  })
  const categories = KIND_CATEGORIES[input.kind]

  const lookIn = async (withConditions: string[]) => {
    try {
      const perArea = await Promise.all(
        areas.map(async (area) => {
          const perSpot = await Promise.all(
            searchSpots(area, SPOT_OFFSET_KM).map((center) =>
              search.near({
                center,
                radiusKm: SPOT_RADIUS_KM,
                categories,
                conditions: withConditions,
                limit: PER_SPOT,
              }),
            ),
          )
          return perSpot.flat()
        }),
      )
      // Each place remembers which area's search found it, so every area gets
      // a share of the list (see the quotas below).
      return perArea.flatMap((venues, area) => venues.map((venue) => ({ venue, area })))
    } catch (error) {
      console.error('[venues] search failed:', error)
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: "Venue search isn't working right now." })
    }
  }
  let found = dedupe(await lookIn(conditions))
  // Map data often leaves out food and access details, so a strict search can
  // come back nearly empty. Then look again without the filter and let the
  // details each place does list decide.
  if (conditions.length && found.length < ENOUGH_FILTERED) found = dedupe([...found, ...(await lookIn([]))])

  const placed = found.flatMap(({ venue, area }) => {
    const town = nearestTown(towns, venue)
    return town ? [{ venue, area, town, fits: fit(venue.facts, group.must) }] : []
  })
  const usable = placed.filter((p) => p.fits !== 'no')
  const asCandidate = (p: (typeof usable)[number]): Candidate => ({
    id: p.venue.placeId,
    name: p.venue.name,
    lat: p.venue.lat,
    lng: p.venue.lng,
    source: 'place',
  })
  // The list comes in pages of VENUE_PAGE, and each page is worked out only
  // from the pages before it, so pressing "Show more" adds places below and
  // never reshuffles the ones already on screen.
  const prune = (list: typeof usable, keep: number) =>
    list.length && keep > 0
      ? pruneCandidates(computed.travelers, list.map(asCandidate), { averageWeight: input.averageWeight, keep })
      : []
  // Estimates pick who gets real drive times, within each area, so the fairest
  // area's places can't take every slot. Places confirmed to suit everyone get
  // first claim on an area's slots, so a closer place with unknown details
  // can't crowd them out. Slots an area can't fill go to the others. Picks
  // keep MIN_GAP_KM apart where they can, so they don't all sit on one block.
  const pickForArea = (inArea: typeof usable, keep: number, taken: LatLng[]) => {
    const yes = inArea.filter((p) => p.fits === 'yes')
    const unknown = inArea.filter((p) => p.fits === 'unknown')
    const ranked = [...prune(yes, yes.length), ...prune(unknown, unknown.length)]
    const picks = spacedPicks(ranked, keep, MIN_GAP_KM, taken)
    taken.push(...picks)
    return picks
  }
  const pickFinalists = (pool: typeof usable, count: number) => {
    const byArea = areas.map((_, i) => pool.filter((p) => p.area === i))
    const quota = Math.ceil(count / Math.max(1, byArea.filter((list) => list.length).length))
    const taken: LatLng[] = []
    const first = byArea.flatMap((inArea) => pickForArea(inArea, quota, taken))
    const picked = new Set(first.map((c) => c.id))
    const spare = count - picked.size
    const rest =
      spare > 0
        ? pickForArea(
            pool.filter((p) => !picked.has(p.venue.placeId)),
            spare,
            taken,
          )
        : []
    return [...first, ...rest].slice(0, count)
  }

  const byId = new Map(usable.map((p) => [p.venue.placeId, p]))
  type Scored = Awaited<ReturnType<typeof scoreWithTimes>>['scored'][number]
  const shown: Scored[] = []
  let waiting: Scored[] = []
  const used = new Set<string>()
  let estimated = false
  for (let page = 0; page < input.limit / VENUE_PAGE; page++) {
    const pool = usable.filter((p) => !used.has(p.venue.placeId))
    const finalists = pickFinalists(pool, REAL_TIMES_PER_PAGE)
    for (const c of finalists) used.add(c.id)
    if (!finalists.length && !waiting.length) break
    const timed = await scoreWithTimes(computed, finalists, travelTimes, input.averageWeight)
    estimated ||= timed.estimated
    const ranked = rankVenues(
      [...waiting, ...timed.scored].map((area) => ({
        area,
        from: byId.get(area.candidate.id)!.area,
        facts: byId.get(area.candidate.id)!.venue.facts,
        score: area.score,
      })),
      group,
    )
    const pageShown = spreadAcrossAreas(ranked, VENUE_PAGE)
    const onPage = new Set(pageShown)
    shown.push(...pageShown.map((v) => v.area))
    // Timed places that missed this page wait for the next one.
    waiting = ranked.filter((v) => !onPage.has(v)).map((v) => v.area)
  }
  const more = shown.length >= input.limit && (waiting.length > 0 || usable.some((p) => !used.has(p.venue.placeId)))

  const names = new Map(computed.members.map((m) => [m.userId, m.name]))
  const myMust = mine.filter((n) => n.strength === 'must').map((n) => n.need)
  const listedPlaces = new Set(listed.map((i) => i.venuePlaceId).filter(Boolean))

  return {
    ready: computed.ready.length,
    searchedAreas: areas.filter((a) => !a.isMidpoint).map((a) => a.name),
    /** One search was around the halfway point, which has no town of its own. */
    nearHalfway: areas.some((a) => a.isMidpoint),
    estimated,
    /** More places can be shown with a higher limit. */
    more,
    venues: shown.map((area) => {
      const { venue, town } = byId.get(area.candidate.id)!
      return {
        token: signVenue(secret, {
          meetupId: input.meetupId,
          placeId: venue.placeId,
          name: venue.name,
          address: venue.address,
          category: venue.category,
          lat: venue.lat,
          lng: venue.lng,
          townId: town.id,
          facts: venue.facts,
        }),
        placeId: venue.placeId,
        name: venue.name,
        address: venue.address,
        category: venue.category,
        lat: venue.lat,
        lng: venue.lng,
        website: venue.website,
        hours: venue.hours,
        features: placeFeatures(venue.facts),
        town: townLabel(town),
        longest: Math.round(area.longest),
        average: Math.round(area.average),
        overLimitCount: area.overLimitCount,
        times: area.times.map((t) => ({
          name: names.get(t.memberId) ?? 'Someone',
          isMe: t.memberId === userId,
          minutes: Math.round(t.minutes),
          maxMinutes: t.maxMinutes,
        })),
        /** The map confirms every must-have in the group. Never says whose. */
        suitsEveryone: fit(venue.facts, group.must) === 'yes',
        /** Against the caller's own must-haves only. */
        fitsMe: fit(venue.facts, myMust),
        onShortlist: listedPlaces.has(venue.placeId),
      }
    }),
  }
}

const FEATURE_LABEL: Record<VenueNeed, string> = {
  vegetarian: 'Vegetarian options',
  vegan: 'Vegan options',
  gluten_free: 'Gluten-free options',
  halal: 'Halal',
  kosher: 'Kosher',
  wheelchair: 'Wheelchair access',
  dogs: 'Dogs welcome',
  outdoor_seating: 'Outdoor seating',
}

/** What the map says a place has, for everyone to see. Says nothing about who asked for it. */
export function placeFeatures(facts: VenueFacts): string[] {
  return (Object.keys(FEATURE_LABEL) as VenueNeed[]).filter((n) => facts[n] === true).map((n) => FEATURE_LABEL[n])
}

/** The fairest few areas to look in: within everyone's limits, or the closest misses. */
function pickAreas(result: FairAreas) {
  const list = result.areas.length ? result.areas : result.overLimit
  return list.slice(0, AREAS_SEARCHED).map((a) => ({
    name: a.candidate.name,
    lat: a.candidate.lat,
    lng: a.candidate.lng,
    isMidpoint: a.candidate.source === 'median',
  }))
}

function dedupe<T extends { venue: FoundVenue }>(found: T[]): T[] {
  const seen = new Set<string>()
  return found.filter(({ venue }) => (seen.has(venue.placeId) ? false : (seen.add(venue.placeId), true)))
}

/**
 * The best `count` venues, in ranked order, with each searched area holding an
 * even share of the places when it has them. Without this the fairest area's
 * places fill the whole list, since they're the closest for everyone. Shares
 * an area can't fill go to the next best places from anywhere.
 */
export function spreadAcrossAreas<V extends { from: number }>(ranked: readonly V[], count: number): V[] {
  const areas = new Set(ranked.map((v) => v.from)).size
  if (!areas) return []
  const share = Math.ceil(count / areas)
  const taken = new Map<number, number>()
  const keep = new Set<V>()
  for (const v of ranked) {
    if (keep.size >= count) break
    const n = taken.get(v.from) ?? 0
    if (n < share) {
      keep.add(v)
      taken.set(v.from, n + 1)
    }
  }
  for (const v of ranked) {
    if (keep.size >= count) break
    keep.add(v)
  }
  return ranked.filter((v) => keep.has(v))
}

/**
 * Real drive times from each member to each place, scored like the fair areas.
 * Falls back to estimates from everyone's town when routing fails, so an exact
 * start can't be worked back from straight-line minutes.
 */
async function scoreWithTimes(
  people: { travelers: Traveler[]; withExact: Traveler[] },
  places: readonly Candidate[],
  travelTimes: TravelTimeProvider | null | undefined,
  averageWeight: number,
) {
  if (places.length === 0) return { scored: [], estimated: !travelTimes }
  const score = async (provider: TravelTimeProvider, who: Traveler[]) => {
    const matrix = await provider.matrix(
      who.map((t) => t.routeOrigin ?? t.origin),
      places,
    )
    const { areas, overLimit } = scoreCandidates(who, places, matrix, { averageWeight })
    return [...areas, ...overLimit]
  }
  if (travelTimes) {
    try {
      return { scored: await score(travelTimes, people.withExact), estimated: false }
    } catch (error) {
      console.error('[routing] real drive times to venues failed, using estimates:', error)
    }
  }
  return { scored: await score(estimatedTravelTimes(), people.travelers), estimated: true }
}

/** Places matching a name near one town, for a member adding somewhere they know. */
export async function findVenue(
  db: Db,
  towns: TownDirectory,
  tools: VenueTools | null | undefined,
  input: { meetupId: string; name: string; townId: number },
  userId: string,
  allow: Allow = defaultAllow,
) {
  await requireMember(db, input.meetupId, userId)
  const { search, secret } = needSearch(tools)
  const town = towns.get(input.townId)
  if (!town) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a town from the list.' })
  limit(allow, userId)
  let found: FoundVenue[]
  try {
    found = await search.byName({ name: input.name, center: town, radiusKm: 15, limit: 6 })
  } catch (error) {
    console.error('[venues] name lookup failed:', error)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: "Venue search isn't working right now." })
  }
  return dedupe(found.map((venue) => ({ venue }))).flatMap(({ venue }) => {
    const near = nearestTown(towns, venue)
    if (!near) return []
    return [
      {
        token: signVenue(secret, {
          meetupId: input.meetupId,
          placeId: venue.placeId,
          name: venue.name,
          address: venue.address,
          category: venue.category,
          lat: venue.lat,
          lng: venue.lng,
          townId: near.id,
          facts: venue.facts,
        }),
        name: venue.name,
        address: venue.address,
        category: venue.category,
        town: townLabel(near),
      },
    ]
  })
}

/** Adds a venue a search handed out. The token says exactly what was found; nothing else is trusted. */
export async function addVenue(
  db: Db,
  towns: TownDirectory,
  tools: VenueTools | null | undefined,
  input: { meetupId: string; venueToken: string; note?: string | undefined },
  userId: string,
) {
  await requireMember(db, input.meetupId, userId)
  const venue = tools ? readVenueToken(tools.secret, input.venueToken, input.meetupId) : null
  if (!venue) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'That venue has expired. Search again and add it from there.' })
  }
  const town = towns.get(venue.townId)
  if (!town) throw new TRPCError({ code: 'BAD_REQUEST', message: 'That venue is in a town Tiny Bee no longer lists.' })
  return insertVenue(db, input.meetupId, userId, venue, townLabel(town), input.note)
}

/**
 * Adds a place a member names themselves, at the town's center. Nothing is
 * known about its food or access, so if anyone has a must-have it shows as
 * maybe not suiting everyone, and never says whose.
 */
export async function addOwnVenue(
  db: Db,
  towns: TownDirectory,
  input: { meetupId: string; name: string; townId: number; note?: string | undefined },
  userId: string,
) {
  await requireMember(db, input.meetupId, userId)
  const town = towns.get(input.townId)
  if (!town) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a town from the list.' })
  return insertVenue(
    db,
    input.meetupId,
    userId,
    {
      meetupId: input.meetupId,
      placeId: '',
      name: input.name,
      address: null,
      category: null,
      lat: town.lat,
      lng: town.lng,
      townId: town.id,
      facts: {},
    },
    townLabel(town),
    input.note,
  )
}

async function insertVenue(
  db: Db,
  meetupId: string,
  userId: string,
  venue: SignedVenue,
  town: string,
  note: string | undefined,
) {
  await requirePlanning(db, meetupId)
  const label = `${venue.name}, ${town}`
  let added: { id: string; label: string } | undefined
  try {
    added = await insertWithSlot(
      db,
      meetupId,
      'venue',
      sql`insert into ${shortlistItem} (meetup_id, town_id, label, lat, lng, note, added_by, kind,
          venue_name, venue_town, venue_address, venue_category, venue_place_id, venue_facts)
        select id, ${venue.townId}, ${label}, ${venue.lat}, ${venue.lng}, ${note || null}, ${userId}, 'venue',
          ${venue.name}, ${town}, ${venue.address}, ${venue.category}, ${venue.placeId || null},
          ${JSON.stringify(venue.facts)}::jsonb
        from slot
        returning id, label`,
    )
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new TRPCError({ code: 'CONFLICT', message: `${venue.name} is already on the shortlist.` })
    }
    throw err
  }
  if (!added) await explainNoSlot(db, meetupId, 'venue')
  return added!
}

/**
 * Everyone's drive time to each venue on the shortlist, for the shortlist and
 * the result. Trips are cached, so after the first look this costs nothing.
 */
export async function shortlistTimes(
  db: Db,
  input: { meetupId: string },
  userId: string,
  travelTimes: TravelTimeProvider | null | undefined,
) {
  await requireMember(db, input.meetupId, userId)
  const [items, members] = await Promise.all([listItems(db, input.meetupId), listMembers(db, input.meetupId)])
  const venues = items.filter((i) => i.kind === 'venue')
  const ready = members.filter(hasStart)
  if (venues.length === 0 || ready.length === 0) return { estimated: !travelTimes, items: [] }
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
  const places: Candidate[] = venues.map((v) => ({ id: v.id, name: v.label, lat: v.lat, lng: v.lng, source: 'place' }))
  const { scored, estimated } = await scoreWithTimes({ travelers, withExact }, places, travelTimes, 0)
  const names = new Map(members.map((m) => [m.userId, m.name]))
  return {
    estimated,
    items: scored.map((area) => ({
      id: area.candidate.id,
      longest: Math.round(area.longest),
      average: Math.round(area.average),
      times: area.times.map((t) => ({
        name: names.get(t.memberId) ?? 'Someone',
        isMe: t.memberId === userId,
        minutes: Math.round(t.minutes),
        maxMinutes: t.maxMinutes,
      })),
    })),
  }
}

/**
 * Each member's drive to one place, by member id, for their own calendar
 * invite. Members with no start are left out. Uses the same cached drive
 * times as the shortlist, so it's free once the results page has loaded.
 */
export async function driveMinutesTo(
  db: Db,
  meetupId: string,
  place: { id: string; name: string; lat: number; lng: number },
  travelTimes: TravelTimeProvider | null | undefined,
): Promise<{ minutes: Map<string, number>; estimated: boolean }> {
  const ready = (await listMembers(db, meetupId)).filter(hasStart)
  if (ready.length === 0) return { minutes: new Map(), estimated: !travelTimes }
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
  const candidate: Candidate = { id: place.id, name: place.name, lat: place.lat, lng: place.lng, source: 'place' }
  const { scored, estimated } = await scoreWithTimes({ travelers, withExact }, [candidate], travelTimes, 0)
  const minutes = new Map<string, number>()
  for (const t of scored[0]?.times ?? []) minutes.set(t.memberId, Math.round(t.minutes))
  return { minutes, estimated }
}
