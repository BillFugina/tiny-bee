import type { LatLng, VenueFacts } from '../../domain/index.js'
import type { VenueKind, VenueNeed } from '../../shared/schemas.js'

/**
 * Real venues (restaurants, bars, cafés, things to do) from Geoapify's Places
 * API, over plain fetch (no SDK). Same key and free daily credits as drive
 * times: one credit per 20 places returned. Data comes from OpenStreetMap, so
 * a place's food and access details are often missing; missing is kept as
 * "unknown", never as a yes.
 */

export type FoundVenue = LatLng & {
  placeId: string
  name: string
  address: string | null
  /** A short, readable kind, like "Italian restaurant" or "Bowling". */
  category: string | null
  facts: VenueFacts
  /** The place's own site, http or https only. */
  website: string | null
  /** Opening hours as the map lists them, made readable, like "Mon–Fri 11 AM–10 PM". */
  hours: string | null
}

export interface VenueSearch {
  /** Venues of these categories within a circle, closest to its center first. */
  near(input: {
    center: LatLng
    radiusKm: number
    categories: readonly string[]
    /** Geoapify conditions that narrow the search, like "vegetarian". */
    conditions: readonly string[]
    limit: number
  }): Promise<FoundVenue[]>
  /** Venues whose name matches, near a point. For a member adding a place they know. */
  byName(input: { name: string; center: LatLng; radiusKm: number; limit: number }): Promise<FoundVenue[]>
}

const ENDPOINT = 'https://api.geoapify.com/v2/places'
const TIMEOUT_MS = 6000

/** Geoapify categories for each kind the app offers. */
export const KIND_CATEGORIES: Record<VenueKind, readonly string[]> = {
  restaurant: ['catering.restaurant'],
  bar: ['catering.bar', 'catering.pub', 'catering.taproom', 'catering.biergarten'],
  cafe: ['catering.cafe'],
  activity: [
    'entertainment.cinema',
    'entertainment.bowling_alley',
    'entertainment.escape_game',
    'entertainment.miniature_golf',
    'entertainment.museum',
    'entertainment.amusement_arcade',
    'entertainment.activity_park',
    'entertainment.culture.theatre',
  ],
}

/** Every kind at once, for looking a place up by name. */
const ANY_VENUE = [...new Set(Object.values(KIND_CATEGORIES).flat())]

/**
 * The Geoapify condition for each need it can filter on. Outdoor seating has
 * none, so it only comes from a place's own details.
 */
export const NEED_CONDITIONS: Partial<Record<VenueNeed, string>> = {
  vegetarian: 'vegetarian',
  vegan: 'vegan',
  gluten_free: 'gluten_free',
  halal: 'halal',
  kosher: 'kosher',
  wheelchair: 'wheelchair.yes',
  dogs: 'dogs.yes',
}

export type GeoapifyVenueOptions = {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  /** Most calls started in any one second. Geoapify's free plan allows 5. */
  perSecond?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** A little over a second, so clock jitter can't squeeze a sixth call in. */
const PACE_WINDOW_MS = 1050

/**
 * Holds each call until fewer than `perSecond` have started in the last
 * second. One venue search asks for several spots at once, and Geoapify
 * answers 429 past its per-second limit. Per function instance only.
 */
export function pacer({
  perSecond,
  now = () => Date.now(),
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: {
  perSecond: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}) {
  const starts: number[] = []
  let queue: Promise<void> = Promise.resolve()
  return {
    /** Resolves when the next call may start. Calls go in the order they asked. */
    wait(): Promise<void> {
      const turn = queue.then(async () => {
        for (;;) {
          const t = now()
          while (starts.length && t - starts[0]! >= PACE_WINDOW_MS) starts.shift()
          if (starts.length < perSecond) {
            starts.push(t)
            return
          }
          await sleep(PACE_WINDOW_MS - (t - starts[0]!))
        }
      })
      queue = turn
      return turn
    },
  }
}

export function geoapifyVenueSearch(apiKey: string, options: GeoapifyVenueOptions = {}): VenueSearch {
  if (!apiKey) throw new Error('GEOAPIFY_API_KEY is empty')
  const { fetchImpl = fetch, timeoutMs = TIMEOUT_MS, perSecond = 5, now, sleep } = options
  const pace = pacer({ perSecond, now, sleep })

  async function call(params: URLSearchParams, confirmed: readonly VenueNeed[]): Promise<FoundVenue[]> {
    await pace.wait()
    params.set('lang', 'en')
    params.set('apiKey', apiKey)
    const response = await fetchImpl(`${ENDPOINT}?${params}`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) {
      // The body can echo the request URL, which holds the key, so it isn't logged.
      throw new Error(`Geoapify places answered ${response.status}`)
    }
    const body = (await response.json()) as { features?: unknown }
    if (!Array.isArray(body.features)) throw new Error('Geoapify places sent an unexpected shape')
    const found: FoundVenue[] = []
    for (const feature of body.features as { properties?: unknown }[]) {
      const venue = parseVenue(feature?.properties, confirmed)
      if (venue) found.push(venue)
    }
    return found
  }

  const circle = (c: LatLng, radiusKm: number) => `circle:${c.lng},${c.lat},${Math.round(radiusKm * 1000)}`

  return {
    async near({ center, radiusKm, categories, conditions, limit }) {
      const params = new URLSearchParams({
        categories: categories.join(','),
        filter: circle(center, radiusKm),
        bias: `proximity:${center.lng},${center.lat}`,
        limit: String(limit),
      })
      if (conditions.length) params.set('conditions', conditions.join(','))
      // The docs don't say whether several conditions combine with AND or OR, so
      // a result only proves a need when it was the one condition asked for.
      const only = conditions.length === 1 ? needForCondition(conditions[0]!) : undefined
      return call(params, only ? [only] : [])
    },
    async byName({ name, center, radiusKm, limit }) {
      const params = new URLSearchParams({
        categories: ANY_VENUE.join(','),
        name,
        filter: circle(center, radiusKm),
        bias: `proximity:${center.lng},${center.lat}`,
        limit: String(limit),
      })
      return call(params, [])
    },
  }
}

function needForCondition(condition: string): VenueNeed | undefined {
  return (Object.entries(NEED_CONDITIONS) as [VenueNeed, string][]).find(([, c]) => c === condition)?.[0]
}

type Raw = Record<string, unknown>

/** One place from a Places response, or null when it lacks a name, an id or a point. */
export function parseVenue(properties: unknown, confirmed: readonly VenueNeed[] = []): FoundVenue | null {
  if (!properties || typeof properties !== 'object') return null
  const p = properties as Raw
  const name = typeof p.name === 'string' ? p.name.trim() : ''
  const placeId = typeof p.place_id === 'string' ? p.place_id : ''
  const { lat, lon } = p
  if (!name || !placeId || placeId.length > 600) return null
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const address = [p.address_line2, p.formatted].find((a): a is string => typeof a === 'string' && !!a.trim())
  const facts = readFacts(p)
  for (const need of confirmed) if (facts[need] !== false) facts[need] = true
  return {
    placeId,
    name: name.slice(0, 120),
    address: address ? address.trim().slice(0, 200) : null,
    lat,
    lng: lon,
    category: categoryLabel(Array.isArray(p.categories) ? p.categories : []),
    facts,
    website: readWebsite(p.website ?? obj(p.contact)?.website ?? raw(p)?.website),
    hours: readableHours(p.opening_hours ?? raw(p)?.opening_hours),
  }
}

function raw(p: Raw): Raw | undefined {
  return obj(obj(p.datasource)?.raw)
}

/** A plain http(s) link with no credentials, or null. */
export function readWebsite(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 300) return null
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || !url.hostname.includes('.')) return null
  return url.toString()
}

const DAYS: Record<string, string> = {
  Mo: 'Mon',
  Tu: 'Tue',
  We: 'Wed',
  Th: 'Thu',
  Fr: 'Fri',
  Sa: 'Sat',
  Su: 'Sun',
  PH: 'Holidays',
}

function clock(h: number, m: number) {
  if (h === 24 || (h === 0 && m === 0)) return 'midnight'
  if (h === 12 && m === 0) return 'noon'
  const suffix = h >= 12 && h < 24 ? 'PM' : 'AM'
  const hour = h % 12 === 0 ? 12 : h % 12
  return m ? `${hour}:${String(m).padStart(2, '0')} ${suffix}` : `${hour} ${suffix}`
}

/**
 * OpenStreetMap opening hours ("Mo-Fr 11:00-22:00; Sa 12:00-23:00") in
 * everyday words. Anything it can't read is shown as listed, after the day
 * names, so a listing is never made to say more than it does.
 */
export function readableHours(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 250) return null
  if (text === '24/7') return 'Open 24 hours'
  const out = text
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) =>
      part
        .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (d) => DAYS[d] ?? d)
        .replace(/(\d{1,2}):(\d{2})/g, (_, h: string, m: string) => clock(Number(h), Number(m)))
        .replace(/\s*-\s*/g, '–')
        .replace(/\boff\b/gi, 'closed')
        .replace(/,(?=\S)/g, ', '),
    )
    .join(' · ')
  return out.slice(0, 200) || null
}

const YES = new Set(['yes', 'only', 'designated', 'leashed'])
const NO = new Set(['no'])

/**
 * What the place's own details say about each need. Geoapify sends some as
 * structured fields (catering.diet, facilities) and keeps the OpenStreetMap
 * tags in datasource.raw; either one is enough.
 */
function readFacts(p: Raw): VenueFacts {
  const facts: VenueFacts = {}
  const set = (need: VenueNeed, value: unknown) => {
    if (facts[need] !== undefined) return
    if (value === true) facts[need] = true
    else if (value === false) facts[need] = false
    else if (typeof value === 'string') {
      const v = value.trim().toLowerCase()
      if (YES.has(v)) facts[need] = true
      else if (NO.has(v)) facts[need] = false
    }
  }
  const catering = obj(p.catering)
  const diet = obj(catering?.diet)
  const facilities = obj(p.facilities)
  const raw = obj(obj(p.datasource)?.raw)

  for (const need of ['vegetarian', 'vegan', 'gluten_free', 'halal', 'kosher'] as const) {
    set(need, diet?.[need])
    set(need, raw?.[`diet:${need}`])
  }
  set('wheelchair', facilities?.wheelchair)
  set('wheelchair', raw?.wheelchair)
  set('dogs', facilities?.dogs)
  set('dogs', raw?.dog ?? raw?.dogs)
  set('outdoor_seating', facilities?.outdoor_seating)
  set('outdoor_seating', raw?.outdoor_seating)
  return facts
}

function obj(value: unknown): Raw | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : undefined
}

const CATEGORY_LABEL: Record<string, string> = {
  'catering.restaurant': 'Restaurant',
  'catering.bar': 'Bar',
  'catering.pub': 'Pub',
  'catering.taproom': 'Taproom',
  'catering.biergarten': 'Beer garden',
  'catering.cafe': 'Café',
  'entertainment.cinema': 'Cinema',
  'entertainment.bowling_alley': 'Bowling',
  'entertainment.escape_game': 'Escape room',
  'entertainment.miniature_golf': 'Mini golf',
  'entertainment.museum': 'Museum',
  'entertainment.amusement_arcade': 'Arcade',
  'entertainment.activity_park': 'Activity park',
  'entertainment.culture.theatre': 'Theater',
}

/** The most telling category, like "Italian restaurant", or null when none is one of ours. */
export function categoryLabel(categories: readonly unknown[]): string | null {
  const list = categories.filter((c): c is string => typeof c === 'string')
  for (const c of list) {
    const cuisine = /^catering\.restaurant\.([a-z_-]+)$/.exec(c)?.[1]
    if (cuisine) return `${titleCase(cuisine.replace(/[_-]+/g, ' '))} restaurant`
  }
  for (const [category, label] of Object.entries(CATEGORY_LABEL).reverse()) {
    if (list.includes(category)) return label
  }
  return null
}

function titleCase(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
