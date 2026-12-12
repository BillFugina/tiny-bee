/**
 * The sample meetup: four made-up people and made-up places, answered in the
 * browser so anyone can look around without an account. Nothing here touches
 * the server or a real member. Fairness and the vote run on the real domain
 * engine, so the Favor choice and the results behave as they do for real.
 */
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server'
import {
  distanceKm,
  estimatedTravelTimes,
  estimateMinutes,
  findFairAreas,
  instantRunoff,
  type FairAreas,
  type LatLng,
  type Traveler,
} from '../../domain/index.js'
import type { ReachArea } from '../../server/maps/reach.js'
import type { AppRouter } from '../../server/routers/index.js'
import {
  FAVOR_CHOICES,
  SHORTLIST_MAX,
  VENUE_NEED_LABEL,
  VENUE_PAGE,
  type VenueKind,
  type VenueNeed,
} from '../../shared/schemas.js'
import { buildIcs, googleCalendarUrl, type CalendarEvent } from '../../shared/ics.js'
import { SAMPLE_TOWNS } from './towns.js'

type Outputs = inferRouterOutputs<AppRouter>
type Inputs = inferRouterInputs<AppRouter>

/** The parts of the meetup a visitor can switch between. */
export type SampleStage = 'planning' | 'voting' | 'decided'

/** The meetup's id. Only the sample uses it; the server never sees it. */
export const SAMPLE_MEETUP_ID = '00000000-0000-4000-8000-00000000b0b0'
export const SAMPLE_TITLE = 'Saturday lunch (sample)'

/** The few writes the sample can't act out fail with this, so a visitor knows why. */
export const SAMPLE_READ_ONLY = "That part isn't in the sample. Start your own meetup to try it for real."

const ME = 'sample-maya'

const PEOPLE = [
  { userId: ME, name: 'Maya', role: 'organizer', town: 'Raleigh, NC', maxMinutes: 75 },
  { userId: 'sample-theo', name: 'Theo', role: 'member', town: 'Greensboro, NC', maxMinutes: 90 },
  { userId: 'sample-priya', name: 'Priya', role: 'member', town: 'Fayetteville, NC', maxMinutes: 90 },
  { userId: 'sample-sam', name: 'Sam', role: 'member', town: 'Durham, NC', maxMinutes: 75 },
] as const

const places = SAMPLE_TOWNS.map(([id, name, lat, lng]) => ({ id, name, lat, lng }))

function town(name: string) {
  const found = places.find((p) => p.name === name)
  if (!found) throw new Error(`The sample has no town called ${name}`)
  return found
}

const travelers: Traveler[] = PEOPLE.map((p) => {
  const t = town(p.town)
  return { memberId: p.userId, origin: { lat: t.lat, lng: t.lng }, maxMinutes: p.maxMinutes }
})
const nameOf = new Map<string, string>(PEOPLE.map((p) => [p.userId, p.name]))

/** Maya's own needs. As for real, only she sees them; the group sees only what everyone must have. */
const MY_NEEDS: { need: VenueNeed; strength: 'must' | 'nice' }[] = [
  { need: 'vegetarian', strength: 'must' },
  { need: 'outdoor_seating', strength: 'nice' },
]
const mustOf = (needs: readonly { need: VenueNeed; strength: 'must' | 'nice' }[]) =>
  needs.filter((n) => n.strength === 'must').map((n) => n.need)
const MY_MUST: VenueNeed[] = mustOf(MY_NEEDS)
/** What the others in the group must have, with no hint of who. */
const OTHERS_MUST: VenueNeed[] = ['wheelchair']
/** Every need someone in the group must have: the others' and Maya's own, as they stand. */
const groupMust = (myMust: readonly VenueNeed[]): VenueNeed[] => [...new Set([...OTHERS_MUST, ...myMust])]

/** A made-up place: its name, what kind of place it is, and what it offers. */
type Made = readonly [name: string, category: string, needs: readonly VenueNeed[], hours: string]

const MADE_UP: Record<VenueKind, readonly Made[]> = {
  restaurant: [
    ['Clover Table', 'American', ['vegetarian', 'wheelchair', 'outdoor_seating'], '11 AM to 9 PM daily'],
    ['Honeycomb Kitchen', 'Southern', ['vegetarian', 'wheelchair'], '11 AM to 10 PM, closed Mondays'],
    ['Saffron and Thyme', 'Indian', ['vegetarian', 'vegan', 'wheelchair'], '11:30 AM to 9:30 PM daily'],
    ['Little Orchard', 'Farm to table', ['vegetarian', 'gluten_free', 'outdoor_seating'], '10 AM to 8 PM daily'],
    ['Bramble Bistro', 'Bistro', ['vegetarian', 'wheelchair'], '11 AM to 9 PM, closed Tuesdays'],
    ['The Copper Pot', 'Southern', ['vegetarian', 'wheelchair', 'outdoor_seating'], '7 AM to 3 PM daily'],
    ['Fern and Fig', 'Mediterranean', ['vegetarian', 'vegan', 'gluten_free', 'wheelchair'], '11 AM to 9 PM daily'],
    ['Hearth Room Pizza', 'Pizza', ['vegetarian', 'wheelchair'], '11 AM to 11 PM daily'],
    ['Golden Lotus', 'Thai', ['vegetarian', 'vegan', 'wheelchair'], '11 AM to 9:30 PM daily'],
    ['Tumbleweed Taqueria', 'Mexican', ['vegetarian', 'wheelchair', 'outdoor_seating'], '10 AM to 10 PM daily'],
    ['Riverbend Noodle Bar', 'Noodles', ['vegetarian', 'wheelchair'], '11 AM to 9 PM daily'],
    ['Juniper House', 'American', ['vegetarian'], '5 PM to 10 PM, closed Sundays'],
    ['Pine Needle Barbecue', 'Barbecue', ['vegetarian', 'wheelchair', 'outdoor_seating'], '11 AM to 8 PM daily'],
    ['Meadowlark Grill', 'Grill', ['vegetarian', 'outdoor_seating'], '11 AM to 10 PM daily'],
    ['Blue Heron Sushi', 'Japanese', ['vegetarian', 'wheelchair'], '11:30 AM to 9 PM daily'],
    ['Sweet Pea Diner', 'Diner', ['vegetarian', 'wheelchair'], '6 AM to 2 PM daily'],
    ['Olive Branch Café', 'Greek', ['vegetarian', 'vegan', 'wheelchair', 'outdoor_seating'], '11 AM to 9 PM daily'],
    ['Red Barn Kitchen', 'Southern', ['vegetarian', 'wheelchair'], '11 AM to 8 PM, closed Mondays'],
    ['Lucky Plum Dumplings', 'Chinese', ['vegetarian', 'wheelchair'], '11 AM to 9:30 PM daily'],
    ['Wild Thyme Tavern', 'Gastropub', ['vegetarian', 'wheelchair', 'outdoor_seating'], '11 AM to 10 PM daily'],
  ],
  bar: [
    ['Hive Taproom', 'Brewery', ['vegetarian', 'wheelchair', 'dogs', 'outdoor_seating'], 'Noon to 10 PM daily'],
    ['The Drowsy Drone', 'Pub', ['vegetarian', 'wheelchair'], '11 AM to midnight daily'],
    ['Lantern Bar', 'Cocktail bar', ['wheelchair'], '4 PM to 1 AM daily'],
    ['Pollen and Pint', 'Taproom', ['vegetarian', 'wheelchair', 'dogs'], '2 PM to 11 PM daily'],
    ['The Quiet Owl', 'Pub', ['vegetarian', 'wheelchair'], '11 AM to 11 PM daily'],
    ['Foxglove Wine Bar', 'Wine bar', ['vegetarian', 'wheelchair', 'outdoor_seating'], '3 PM to 11 PM, closed Mondays'],
    ['Barrel and Bloom', 'Brewery', ['vegetarian', 'wheelchair', 'dogs', 'outdoor_seating'], 'Noon to 9 PM daily'],
    ['The Tin Rooster', 'Pub', ['vegetarian'], '11 AM to midnight daily'],
    ['Night Heron', 'Cocktail bar', ['vegetarian', 'wheelchair'], '5 PM to 1 AM daily'],
    ['Cider Shed', 'Cidery', ['vegetarian', 'wheelchair', 'dogs', 'outdoor_seating'], 'Noon to 8 PM daily'],
    ['Old Mill Taproom', 'Taproom', ['vegetarian', 'wheelchair'], '1 PM to 10 PM daily'],
    ['Gray Fox Tavern', 'Pub', ['vegetarian', 'wheelchair', 'outdoor_seating'], '11 AM to 11 PM daily'],
    ['Moonvine Wine Bar', 'Wine bar', ['vegetarian'], '4 PM to 11 PM daily'],
    ['Ironwood Brewing', 'Brewery', ['vegetarian', 'wheelchair', 'dogs'], 'Noon to 10 PM daily'],
    ['Firefly Lounge', 'Lounge', ['vegetarian', 'wheelchair'], '4 PM to midnight daily'],
    ['Copperhead Saloon', 'Pub', ['wheelchair'], '3 PM to 1 AM daily'],
    ['Bramblewood Brewing', 'Brewery', ['vegetarian', 'wheelchair', 'dogs', 'outdoor_seating'], 'Noon to 9 PM daily'],
    ['The Rusty Bell', 'Pub', ['vegetarian', 'wheelchair'], '11 AM to midnight daily'],
    ['Porchlight Taproom', 'Taproom', ['vegetarian', 'wheelchair', 'outdoor_seating'], '2 PM to 10 PM daily'],
    ['Velvet Fern', 'Cocktail bar', ['vegetarian'], '5 PM to midnight, closed Mondays'],
  ],
  cafe: [
    ['Wildflower Café', 'Café', ['vegetarian', 'vegan', 'wheelchair', 'outdoor_seating'], '7 AM to 4 PM daily'],
    ['Morning Glory Coffee', 'Coffee shop', ['vegetarian', 'wheelchair'], '6:30 AM to 6 PM daily'],
    ['The Sleepy Bee', 'Café', ['vegetarian', 'wheelchair', 'dogs'], '7 AM to 3 PM daily'],
    ['Sugarleaf Bakery', 'Bakery', ['vegetarian', 'gluten_free', 'wheelchair'], '7 AM to 2 PM, closed Mondays'],
    ['Bluebird Coffee House', 'Coffee shop', ['vegetarian', 'wheelchair', 'outdoor_seating'], '6 AM to 7 PM daily'],
    ['Thistle and Crumb', 'Bakery', ['vegetarian', 'wheelchair'], '7 AM to 3 PM daily'],
    ['Maple Hollow Café', 'Café', ['vegetarian', 'vegan', 'wheelchair'], '8 AM to 4 PM daily'],
    ['Poppyseed Bakery', 'Bakery', ['vegetarian'], '6 AM to 1 PM daily'],
    ['Two Wrens Coffee', 'Coffee shop', ['vegetarian', 'wheelchair', 'dogs', 'outdoor_seating'], '7 AM to 5 PM daily'],
    ['Daybreak Roasters', 'Coffee shop', ['vegetarian', 'wheelchair'], '6:30 AM to 4 PM daily'],
    ['Lemon Balm Café', 'Café', ['vegetarian', 'vegan', 'gluten_free', 'wheelchair'], '8 AM to 3 PM daily'],
    ['Kettle and Quill', 'Tea room', ['vegetarian', 'wheelchair'], '10 AM to 6 PM, closed Tuesdays'],
    ['Sunroom Café', 'Café', ['vegetarian', 'wheelchair', 'outdoor_seating'], '7 AM to 3 PM daily'],
    ['Acorn Coffee Bar', 'Coffee shop', ['vegetarian', 'wheelchair'], '7 AM to 6 PM daily'],
    ['Cinnamon Hill Bakery', 'Bakery', ['vegetarian', 'wheelchair'], '6:30 AM to 2 PM daily'],
    ['Robin Song Coffee', 'Coffee shop', ['vegetarian', 'wheelchair', 'outdoor_seating'], '7 AM to 5 PM daily'],
    ['Teacup and Twine', 'Tea room', ['vegetarian', 'vegan', 'wheelchair'], '9 AM to 5 PM daily'],
    ['Honeysuckle Café', 'Café', ['vegetarian', 'wheelchair', 'dogs', 'outdoor_seating'], '7 AM to 3 PM daily'],
    ['Little Ember Roasters', 'Coffee shop', ['vegetarian', 'wheelchair'], '6 AM to 4 PM daily'],
    ['Sparrow Crêpes', 'Crêperie', ['vegetarian', 'gluten_free', 'wheelchair'], '8 AM to 3 PM, closed Tuesdays'],
  ],
  activity: [
    ['Pinwheel Lanes', 'Bowling', ['vegetarian', 'wheelchair'], 'Noon to 11 PM daily'],
    ['Leapfrog Mini Golf', 'Mini golf', ['wheelchair', 'outdoor_seating'], '10 AM to 9 PM daily'],
    ['Dice and Dragons', 'Board game café', ['vegetarian', 'vegan', 'wheelchair'], '11 AM to 11 PM daily'],
    ['The Locked Hive', 'Escape room', ['wheelchair'], '10 AM to 10 PM daily'],
    ['Pixel Barn Arcade', 'Arcade', ['vegetarian', 'wheelchair'], 'Noon to 10 PM daily'],
    ['Sunflower Pottery Studio', 'Pottery class', ['wheelchair'], '10 AM to 6 PM, closed Mondays'],
    ['Riverwalk Kayaks', 'Kayak rental', ['dogs', 'outdoor_seating'], '9 AM to 6 PM daily'],
    ['Greenway Bike Rentals', 'Bike rental', ['dogs', 'outdoor_seating'], '8 AM to 7 PM daily'],
    ['Twin Oaks Disc Golf', 'Disc golf', ['dogs', 'outdoor_seating'], 'Dawn to dusk daily'],
    ['Painted Fox Art Studio', 'Painting class', ['vegetarian', 'wheelchair'], '10 AM to 8 PM daily'],
    ['Moonbeam Karaoke', 'Karaoke', ['vegetarian', 'wheelchair'], '5 PM to 1 AM daily'],
    ['Cardinal Climbing Gym', 'Climbing gym', ['wheelchair'], '6 AM to 10 PM daily'],
    ['Starling Trivia Hall', 'Trivia nights', ['vegetarian', 'wheelchair'], '4 PM to midnight daily'],
    ['Hilltop Orchard Tours', 'Farm tour', ['vegetarian', 'dogs', 'outdoor_seating'], '9 AM to 5 PM daily'],
    ['Lucky Strike Billiards', 'Billiards', ['vegetarian', 'wheelchair'], 'Noon to midnight daily'],
    ['Willow Creek Stables', 'Trail rides', ['outdoor_seating'], '9 AM to 4 PM, closed Mondays'],
    ['Comet Roller Rink', 'Roller skating', ['vegetarian', 'wheelchair'], '4 PM to 10 PM daily'],
    ['Bumblebee Cooking School', 'Cooking class', ['vegetarian', 'vegan', 'wheelchair'], '10 AM to 8 PM daily'],
    ['Silver Screen Cinema', 'Movie theater', ['vegetarian', 'wheelchair'], 'Noon to 11 PM daily'],
    ['Foxfire Ropes Course', 'Ropes course', ['outdoor_seating'], '10 AM to 6 PM daily'],
  ],
}

/** How many made-up places each searched town gets, per kind. */
const PER_TOWN = 4

/** The weights behind the Favor choices, as the meetup page offers them. */
const WEIGHTS = FAVOR_CHOICES.map((c) => c.weight)

type Spot = { id: string; name: string; lat: number; lng: number }

const has = (needs: readonly VenueNeed[]) => (need: VenueNeed) => needs.includes(need)
const fitOf = (needs: readonly VenueNeed[], wanted: readonly VenueNeed[]) =>
  wanted.every(has(needs)) ? ('yes' as const) : ('unknown' as const)

/** A small, steady offset from the town's centre, so pins don't stack. */
function nudge(seed: number): number {
  return (((seed * 7919) % 21) - 10) * 0.0011
}

type SampleVenue = Outputs['venues']['search']['venues'][number]

function timesTo(point: LatLng) {
  const times = travelers.map((t) => ({
    name: nameOf.get(t.memberId) ?? 'Someone',
    isMe: t.memberId === ME,
    minutes: Math.round(estimateMinutes(t.origin, point)),
    maxMinutes: t.maxMinutes,
  }))
  const longest = Math.max(...times.map((t) => t.minutes))
  const average = Math.round(times.reduce((sum, t) => sum + t.minutes, 0) / times.length)
  const overLimitCount = times.filter((t) => t.minutes > t.maxMinutes).length
  return { times, longest, average, overLimitCount }
}

/**
 * The made-up places of one kind in one town. Each town a Favor choice can
 * reach gets its own run of names, so a place keeps its name whichever choice
 * is picked and no name shows twice in one search.
 */
async function venuesIn(where: Spot, kind: VenueKind, myMust: readonly VenueNeed[] = MY_MUST): Promise<SampleVenue[]> {
  const pool = MADE_UP[kind]
  const towns = await reachableTowns()
  const rank = towns.indexOf(where.id)
  const start = ((rank < 0 ? towns.length : rank) * PER_TOWN) % pool.length
  return Array.from({ length: PER_TOWN }, (_, j) => {
    const index = (start + j) % pool.length
    const [name, category, needs, hours] = pool[index]!
    const seed = Number(where.id) + index * 31
    const lat = where.lat + nudge(seed)
    const lng = where.lng + nudge(seed + 11)
    const placeId = `sample-${where.id}-${kind}-${index}`
    return {
      token: `sample-token-${placeId}`,
      placeId,
      name,
      address: null,
      category,
      lat,
      lng,
      website: null,
      hours,
      features: needs.map((n) => VENUE_NEED_LABEL[n]),
      town: where.name,
      ...timesTo({ lat, lng }),
      suitsEveryone: fitOf(needs, groupMust(myMust)) === 'yes',
      fitsMe: fitOf(needs, myMust),
      onShortlist: false,
    }
  })
}

async function fairAreas(averageWeight: number): Promise<FairAreas> {
  return findFairAreas({ travelers, places, travelTimes: estimatedTravelTimes(), averageWeight })
}

function presentArea(area: FairAreas['areas'][number]) {
  return {
    id: area.candidate.id,
    name: area.candidate.name,
    isMidpoint: area.candidate.source === 'median',
    lat: area.candidate.lat,
    lng: area.candidate.lng,
    longest: Math.round(area.longest),
    average: Math.round(area.average),
    overLimitCount: area.overLimitCount,
    times: area.times.map((t) => ({
      name: nameOf.get(t.memberId) ?? 'Someone',
      isMe: t.memberId === ME,
      minutes: Math.round(t.minutes),
      maxMinutes: t.maxMinutes,
    })),
  }
}

/**
 * Where venues are searched, as the server does it: the fairest three areas.
 * The midpoint isn't a town, so its places go to the nearest town not already
 * searched, and the search says it looked near the halfway point.
 */
async function searchedAreas(averageWeight: number) {
  const result = await fairAreas(averageWeight)
  const areas = (result.areas.length ? result.areas : result.overLimit).slice(0, 3).map((a) => a.candidate)
  const named = areas.filter((a) => a.source !== 'median')
  const nearHalfway = named.length < areas.length
  const towns: Spot[] = named.map(({ id, name, lat, lng }) => ({ id, name, lat, lng }))
  const midpoint = areas.find((a) => a.source === 'median')
  if (midpoint) {
    const nearest = places
      .filter((p) => !towns.some((t) => t.id === p.id))
      .sort((a, b) => estimateMinutes(midpoint, a) - estimateMinutes(midpoint, b))[0]
    if (nearest) towns.push(nearest)
  }
  return { names: named.map((a) => a.name), nearHalfway, towns }
}

let reachable: Promise<string[]> | undefined

/** Every town a venue search can land in, in the order the Favor choices first reach them. */
function reachableTowns(): Promise<string[]> {
  reachable ??= (async () => {
    const ids: string[] = []
    for (const weight of WEIGHTS) {
      for (const t of (await searchedAreas(weight)).towns) if (!ids.includes(t.id)) ids.push(t.id)
    }
    return ids
  })()
  return reachable
}

/** The shortlist: the top places the group picked, from the fairest towns at an even split. */
async function shortlistVenues(myMust: readonly VenueNeed[] = MY_MUST): Promise<SampleVenue[]> {
  const { towns } = await searchedAreas(0)
  const picks: [number, VenueKind][] = [
    [0, 'restaurant'],
    [1, 'restaurant'],
    [2, 'activity'],
  ]
  const found = await Promise.all(
    picks.map(async ([i, kind]) => (towns[i] ? (await venuesIn(towns[i], kind, myMust))[0] : undefined)),
  )
  return found.filter((v) => v !== undefined)
}

const shortlistId = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`

/** Who backs which place, best first. While voting is open, everyone but Maya (the visitor) has voted. */
const BALLOTS: Record<string, number[]> = {
  [ME]: [0, 2, 1],
  'sample-theo': [1, 0, 2],
  'sample-priya': [2, 1, 0],
  'sample-sam': [0, 1, 2],
}

/** A Saturday about two weeks out, at noon in North Carolina. */
function nextSaturdayLunch(now: Date): Date {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 14, 17))
  day.setUTCDate(day.getUTCDate() + ((6 - day.getUTCDay() + 7) % 7))
  return day
}

const MESSAGES: Outputs['checkin']['history']['messages'] = [
  { id: 1, role: 'user', text: "I'm coming from Raleigh. I'd rather not drive much more than an hour and a quarter." },
  {
    id: 2,
    role: 'assistant',
    text: 'Got it: you start in Raleigh, with a 75-minute limit. Anything a place has to have for you?',
  },
  { id: 3, role: 'user', text: 'Vegetarian food is a must. A patio would be nice.' },
  {
    id: 4,
    role: 'assistant',
    text: "Saved. Places without vegetarian food won't show, and ones with outdoor seating move up for you. Nobody else sees your needs. Theo, Priya and Sam have added their starts, so the venues are ready.",
    offer: 'towns',
  },
]

type RouterKey = Exclude<keyof Outputs, 'health' | 'email' | 'me'>
type Handlers = {
  [R in RouterKey]?: {
    [P in keyof Outputs[R]]?: (input: Inputs[R][P]) => Outputs[R][P] | Promise<Outputs[R][P]>
  }
}

type ShortlistItem = Outputs['shortlist']['list']['items'][number]
type Message = Outputs['checkin']['history']['messages'][number]
type MyNeeds = Outputs['venues']['myNeeds']['needs']

/** The browser key for Google maps, or null when this deployment has maps off. */
export type SampleMapsConfig = Outputs['maps']['config']

/** Points around each circle. Plenty for a smooth edge at the zooms the map fits to. */
const CIRCLE_POINTS = 64

/**
 * Roughly how far someone can drive in `minutes`, as a circle around their
 * town. The sample's drive times are the same straight-line estimates, so the
 * circles agree with the times on the cards. Real meetups draw road-based areas.
 */
export function driveCircle(center: LatLng, minutes: number): ReachArea {
  // Minutes per km, from the same estimate the sample's drive times use.
  const probe = { lat: center.lat + 0.1, lng: center.lng }
  const km = minutes / (estimateMinutes(center, probe) / distanceKm(center, probe))
  const latKm = distanceKm(center, { lat: center.lat + 1, lng: center.lng })
  const lngKm = distanceKm(center, { lat: center.lat, lng: center.lng + 1 })
  const round = (n: number) => Math.round(n * 1e5) / 1e5
  const ring = Array.from({ length: CIRCLE_POINTS + 1 }, (_, i) => {
    const angle = (2 * Math.PI * (i % CIRCLE_POINTS)) / CIRCLE_POINTS
    return [round(center.lng + (km / lngKm) * Math.sin(angle)), round(center.lat + (km / latKm) * Math.cos(angle))]
  })
  return { type: 'MultiPolygon', coordinates: [[ring]] }
}

/** The made-up group on the map: a pin on each person's town, and how far each will drive. */
function mapPeople(): Outputs['maps']['people'] {
  return {
    reach: null,
    failed: false,
    people: PEOPLE.map((p) => {
      const t = town(p.town)
      return {
        name: p.name,
        isMe: p.userId === ME,
        town: t.name,
        lat: t.lat,
        lng: t.lng,
        maxMinutes: p.maxMinutes,
        shownMinutes: p.maxMinutes,
        area: driveCircle(t, p.maxMinutes),
      }
    }),
  }
}

type When = { startsAt: Date; timeZone: string; durationMinutes: number }

/**
 * What the visitor has done in the sample, kept in the page only. It lasts
 * while they move between stages, so a place they shortlist is on the ballot,
 * and it's gone when they leave or reload. Nothing here reaches the server.
 */
export interface SampleState {
  /** Places the visitor put on the shortlist, in the order they added them. */
  added: ShortlistItem[]
  /** How many places the visitor has ever added, so each new one gets an id of its own. */
  addedCount: number
  /** Shortlist places the visitor took off, by id. */
  removed: Set<string>
  /** The visitor's own messages to the planner and its replies. */
  chat: Message[]
  /** Maya's ballot: what the visitor cast, "none" if voting closed without it, or null for the sample's own. */
  ballot: string[] | 'none' | null
  /** The voting deadline the visitor picked; undefined keeps the sample's own. */
  deadline?: Date | null
  /** Maya's venue needs, once the visitor changes them. */
  needs: MyNeeds | null
  /** The meetup time, once the visitor sets one. */
  when: When | null
}

export function newSampleState(): SampleState {
  return { added: [], addedCount: 0, removed: new Set(), chat: [], ballot: null, needs: null, when: null }
}

/** The planner's answers in the sample. It can't really plan, so it says what it would do. */
const SAMPLE_REPLIES = [
  "This is only a sample, so I can't change Maya's plans. In your own meetup I'd take that in as we talk: your start, how far you'll drive, and anything a place has to have. Everyone's starts are in here, so the venues are ready to look at.",
  "Still a sample, so nothing changes here. Start your own meetup and I'll plan it with you for real. Meanwhile, the venues for this group are ready.",
] as const

/** Ids for places the visitor adds, in the same shape as the server's. */
const addedId = (n: number) => `00000000-0000-4000-8000-${String(1_000_000_000_000 + n).slice(1)}`

/** A random 32-character ballot token, shaped like the server's. */
function sampleToken(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
  return Array.from({ length: 32 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
}

/** The answers to every read the meetup page makes, for one stage of the sample. */
export function sampleHandlers(
  stage: SampleStage,
  now = new Date(),
  state: SampleState = newSampleState(),
  /** Asks the real app for its map key, so the sample shows a map when the app does. */
  mapsConfig: () => Promise<SampleMapsConfig> = async () => null,
): Handlers {
  const phase = stage
  const defaultWhen: When = {
    startsAt: nextSaturdayLunch(now),
    timeZone: 'America/New_York',
    durationMinutes: 120,
  }
  const defaultDeadline = new Date(now.getTime() + 2 * 24 * 60 * 60_000)
  const myNeeds = () => state.needs ?? MY_NEEDS
  const myMust = () => mustOf(myNeeds())

  const baseItems = async () =>
    (await shortlistVenues(myMust())).map((v, i) => ({
      id: shortlistId(i),
      kind: 'venue' as const,
      townId: Number(town(v.town).id),
      label: `${v.name}, ${v.town}`,
      lat: v.lat,
      lng: v.lng,
      note: null,
      addedBy: nameOf.get(PEOPLE[i % PEOPLE.length]!.userId) ?? 'Someone',
      canRemove: false,
      venue: {
        name: v.name,
        town: v.town,
        address: v.address,
        category: v.category,
        lat: v.lat,
        lng: v.lng,
        suitsEveryone: v.suitsEveryone,
        fitsMe: v.fitsMe,
      },
    }))

  /** The shortlist as it stands: the group's picks and the visitor's, less what the visitor took off. */
  const shortlistItems = async (): Promise<ShortlistItem[]> =>
    [...(await baseItems()), ...state.added]
      .filter((item) => !state.removed.has(item.id))
      // Maya organizes, so while planning she can take any place off, as for real.
      .map((item) => ({ ...item, canRemove: phase === 'planning' }))

  /** Everyone's ballots. The others rank the visitor's places last; Maya's is the visitor's own. */
  const ballots = async (): Promise<string[][]> => {
    const ids = (await baseItems()).map((i) => i.id)
    const extra = state.added.map((i) => i.id)
    const sampleBallot = (who: string) => [...BALLOTS[who]!.map((r) => ids[r]!), ...extra]
    const others = PEOPLE.filter((p) => p.userId !== ME).map((p) => sampleBallot(p.userId))
    if (state.ballot === 'none') return others
    return [...others, state.ballot ?? sampleBallot(ME)]
  }

  const result = async () => {
    const items = await shortlistItems()
    const ids = items.map((i) => i.id)
    const label = new Map(items.map((i) => [i.id, i.label]))
    const name = (id: string | null) => (id === null ? null : (label.get(id) ?? id))
    const outcome = instantRunoff(ids, await ballots())
    return {
      winner: outcome.winner === null ? null : { id: outcome.winner, label: name(outcome.winner)! },
      rounds: outcome.rounds.map((round) => ({
        number: round.number,
        active: round.active,
        exhausted: round.exhausted,
        tallies: Object.entries(round.tallies)
          .map(([id, votes]) => ({ id, label: label.get(id) ?? id, votes }))
          .sort((a, b) => b.votes - a.votes),
        eliminated: name(round.eliminated),
        winner: name(round.winner),
        reason: round.reason.kind,
        tieBrokenByRound: round.reason.kind === 'tie-broken-by-earlier-round' ? round.reason.round : null,
        tied: 'tied' in round.reason ? round.reason.tied.map((id) => name(id)!) : [],
      })),
    }
  }

  return {
    meetups: {
      get: () => ({
        id: SAMPLE_MEETUP_ID,
        title: SAMPLE_TITLE,
        phase,
        myExactStart: false,
        addressSearch: false,
        members: PEOPLE.map((p) => {
          const t = town(p.town)
          return {
            userId: p.userId,
            name: p.name,
            role: p.role,
            isMe: p.userId === ME,
            start: { townId: Number(t.id), label: t.name },
            maxMinutes: p.maxMinutes,
          }
        }),
      }),
      fairAreas: async ({ averageWeight }) => {
        const found = await fairAreas(averageWeight ?? 0)
        return {
          estimated: true,
          ready: PEOPLE.length,
          waitingOn: [],
          areas: found.areas.slice(0, 5).map(presentArea),
          closestMisses: found.areas.length === 0 ? found.overLimit.slice(0, 3).map(presentArea) : [],
        }
      },
    },
    places: {
      search: ({ q }) => {
        const query = q.trim().toLowerCase()
        return places
          .filter((p) => p.name.toLowerCase().startsWith(query))
          .slice(0, 8)
          .map((p) => ({ id: Number(p.id), label: p.name }))
      },
    },
    checkin: { history: () => ({ enabled: true, messages: [...MESSAGES, ...state.chat] }) },
    profile: { forMeetup: () => ({ saved: null, matchesSaved: false, canSave: false }) },
    calendar: {
      // Maya's own calendar file, as a real member gets once the place and time are set. The place is made up.
      mine: async () => {
        if (stage !== 'decided') return null
        const won = (await result()).winner
        const item = won ? (await shortlistItems()).find((i) => i.id === won.id) : undefined
        if (!item) return null
        const when = state.when ?? defaultWhen
        const name = item.venue?.name ?? item.label
        const event: CalendarEvent = {
          uid: `meetup-${SAMPLE_MEETUP_ID}@tiny-bee`,
          sequence: 0,
          start: when.startsAt,
          end: new Date(when.startsAt.getTime() + when.durationMinutes * 60_000),
          summary: SAMPLE_TITLE,
          location: item.venue ? [name, item.venue.address ?? item.venue.town].filter(Boolean).join(', ') : item.label,
          description: `The group picked ${name} on Tiny Bee. This is a sample meetup, so the place is made up.`,
          url: null,
          geo: null,
          stamp: now,
        }
        return { ics: buildIcs(event), filename: 'sample-meetup.ics', googleUrl: googleCalendarUrl(event) }
      },
    },
    invites: { available: () => ({ available: false }), list: () => [] },
    maps: { config: () => mapsConfig(), people: () => mapPeople() },
    live: { token: () => null },
    shortlist: {
      list: async () => ({ phase, max: SHORTLIST_MAX, kind: 'venue' as const, items: await shortlistItems() }),
    },
    venues: {
      available: () => ({ search: true, ratings: false }),
      myNeeds: () => ({ needs: myNeeds() }),
      find: () => [],
      search: async ({ kind, averageWeight, limit }) => {
        const areas = await searchedAreas(averageWeight ?? 0)
        const found = await Promise.all(areas.towns.map((t) => venuesIn(t, kind, myMust())))
        const listed = new Set((await shortlistItems()).map((i) => i.label))
        const weight = averageWeight ?? 0
        const score = (v: SampleVenue) => (1 - weight) * v.longest + weight * v.average
        const all = found
          .flat()
          .map((v) => ({ ...v, onShortlist: listed.has(`${v.name}, ${v.town}`) }))
          .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name))
        const shown = limit ?? VENUE_PAGE
        return {
          ready: PEOPLE.length,
          searchedAreas: areas.names,
          nearHalfway: areas.nearHalfway,
          estimated: true,
          more: all.length > shown,
          venues: all.slice(0, shown),
        }
      },
      shortlistTimes: async () => ({
        estimated: true,
        items: (await shortlistItems()).map((item) => {
          const { times, longest, average } = timesTo(item)
          return { id: item.id, longest, average, times }
        }),
      }),
    },
    vote: {
      mine: ({ token }) => (token && Array.isArray(state.ballot) ? { ranking: state.ballot } : null),
      status: async () => {
        const items = await shortlistItems()
        const voted = stage === 'planning' ? 0 : stage === 'voting' ? 3 : state.ballot === 'none' ? 3 : 4
        return {
          phase,
          deadline: stage === 'voting' ? (state.deadline === undefined ? defaultDeadline : state.deadline) : null,
          isOrganizer: true,
          iVoted: false,
          turnout: { voted, members: PEOPLE.length },
          candidates: stage === 'planning' ? [] : items.map((i) => ({ id: i.id, label: i.label })),
          canOpen: stage === 'planning',
          canClose: stage === 'voting',
          canReopen: false,
          when: state.when ?? defaultWhen,
          canSetTime: true,
          result: stage === 'decided' ? await result() : null,
        }
      },
    },
  }
}

/**
 * The writes the sample acts out in the page, so a visitor sees what each one
 * does. They change `state` and nothing else; `go` moves the sample to another
 * stage, as opening, closing or finishing a vote does for real.
 */
export function sampleMutations(
  stage: SampleStage,
  state: SampleState,
  go: (next: SampleStage) => void,
  now = () => new Date(),
): Handlers {
  const handlers = sampleHandlers(stage, now(), state)
  const list = () => handlers.shortlist!.list!({ meetupId: SAMPLE_MEETUP_ID }) as Promise<Outputs['shortlist']['list']>

  /** Puts an item on the shortlist, with the same checks the server makes. */
  const addItem = async (item: Omit<ShortlistItem, 'id' | 'addedBy' | 'canRemove'>) => {
    if (stage !== 'planning') throw new Error('Voting has opened, so the shortlist is set.')
    const current = await list()
    if (current.items.some((i) => i.label === item.label)) {
      throw new Error('That place is already on the shortlist.')
    }
    if (current.items.length >= SHORTLIST_MAX) throw new Error('The shortlist is full.')
    const added: ShortlistItem = {
      ...item,
      id: addedId(++state.addedCount),
      addedBy: nameOf.get(ME) ?? 'You',
      canRemove: true,
    }
    state.added.push(added)
    return { id: added.id, label: added.label }
  }

  return {
    venues: {
      add: async ({ venueToken, note }) => {
        const placeId = venueToken.replace(/^sample-token-/, '')
        const [, townId, kind] = placeId.split('-')
        const where = places.find((p) => p.id === townId)
        const kinds = Object.keys(MADE_UP) as VenueKind[]
        const venue =
          where && kinds.includes(kind as VenueKind)
            ? (await venuesIn(where, kind as VenueKind, mustOf(state.needs ?? MY_NEEDS))).find(
                (v) => v.placeId === placeId,
              )
            : undefined
        if (!venue || !where) throw new Error("That place isn't in the sample.")
        return addItem({
          kind: 'venue',
          townId: Number(where.id),
          label: `${venue.name}, ${venue.town}`,
          lat: venue.lat,
          lng: venue.lng,
          note: note?.trim() || null,
          venue: {
            name: venue.name,
            town: venue.town,
            address: null,
            category: venue.category,
            lat: venue.lat,
            lng: venue.lng,
            suitsEveryone: venue.suitsEveryone,
            fitsMe: venue.fitsMe,
          },
        })
      },
      addOwn: ({ name, townId, note }) => {
        const where = places.find((p) => Number(p.id) === townId)
        if (!where) throw new Error('Pick a town.')
        const clean = name.trim()
        return addItem({
          kind: 'venue',
          townId,
          label: `${clean}, ${where.name}`,
          lat: where.lat,
          lng: where.lng,
          note: note?.trim() || null,
          venue: {
            name: clean,
            town: where.name,
            address: null,
            category: null,
            lat: where.lat,
            lng: where.lng,
            suitsEveryone: false,
            fitsMe: 'unknown',
          },
        })
      },
      setMyNeeds: ({ needs }) => {
        state.needs = needs
        return { needs }
      },
    },
    shortlist: {
      remove: async ({ itemId }) => {
        if (stage !== 'planning') throw new Error('Voting has opened, so the shortlist is set.')
        if (!(await list()).items.some((i) => i.id === itemId)) throw new Error('That place is not on the shortlist.')
        const index = state.added.findIndex((i) => i.id === itemId)
        if (index >= 0) state.added.splice(index, 1)
        else state.removed.add(itemId)
        return { removed: true }
      },
    },
    checkin: {
      send: ({ text }) => {
        const asked = state.chat.filter((m) => m.role === 'user').length
        const nextId = MESSAGES.length + state.chat.length + 1
        const messages: Message[] = [
          { id: nextId, role: 'user', text: text.trim() },
          {
            id: nextId + 1,
            role: 'assistant',
            text: SAMPLE_REPLIES[Math.min(asked, SAMPLE_REPLIES.length - 1)]!,
            offer: 'towns',
          },
        ]
        state.chat.push(...messages)
        return { messages }
      },
    },
    vote: {
      open: async ({ deadline }) => {
        if (stage !== 'planning') throw new Error('Voting is already open.')
        if ((await list()).items.length < 2) throw new Error('Put at least two places on the shortlist first.')
        state.ballot = null
        state.deadline = deadline
        go('voting')
        return { opened: true }
      },
      cast: async ({ ranking, token }) => {
        if (stage !== 'voting') throw new Error('Voting is not open.')
        const ids = new Set((await list()).items.map((i) => i.id))
        if (ranking.length !== ids.size || ranking.some((id) => !ids.has(id))) {
          throw new Error('Rank every place on the shortlist.')
        }
        state.ballot = [...ranking]
        // Theo, Priya and Sam have voted, so Maya's ballot is the last one and closes the vote, as for real.
        go('decided')
        return { token: token ?? sampleToken(), changed: !!token }
      },
      close: () => {
        if (stage !== 'voting') throw new Error('Voting is not open.')
        state.ballot = 'none'
        go('decided')
        return { closed: true }
      },
      reopen: () => {
        if (stage !== 'decided') throw new Error('There is no vote to reopen.')
        state.ballot = null
        go('planning')
        return { reopened: true }
      },
    },
    calendar: {
      setTime: ({ startsAt, timeZone, durationMinutes }) => {
        if (startsAt.getTime() <= now().getTime()) throw new Error('Pick a time in the future.')
        state.when = { startsAt, timeZone, durationMinutes }
        return { saved: true }
      },
    },
  }
}
