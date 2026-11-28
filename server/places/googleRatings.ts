import { distanceKm } from '../../domain/index.js'
import type { LatLng } from '../../domain/index.js'

/**
 * Star ratings, prices and a short description from Google's Places API (New) Text Search, over
 * plain fetch. The free map data (OpenStreetMap) has neither, so each venue on
 * screen is looked up by name at its own point and matched only when Google's
 * place is close by and has a matching name. Google bills each lookup, so
 * nothing here runs without GOOGLE_PLACES_API_KEY, and nothing is stored:
 * Google's terms don't allow keeping its place details.
 */

export type VenueRating = {
  /** Stars out of 5, or null when Google has none. */
  rating: number | null
  ratingCount: number | null
  /** "$" to "$$$$", or "Free". */
  priceLevel: string | null
  /** Like "$20–30" a person, when Google lists a range. */
  priceRange: string | null
  /** The place on Google Maps, for the attribution link. */
  mapsUrl: string | null
  /** Google's one-line description, like "Casual spot for dosas and thalis", when it has one. */
  summary: string | null
}

export interface RatingLookup {
  /** Google's details for the place with this name at this point, or null when none matches. */
  find(venue: LatLng & { name: string }): Promise<VenueRating | null>
}

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText'
const FIELDS = [
  'places.displayName',
  'places.location',
  'places.rating',
  'places.userRatingCount',
  'places.priceLevel',
  'places.priceRange',
  'places.googleMapsUri',
  // Google's own short description. It moves each lookup to the Enterprise +
  // Atmosphere tier ($40 rather than $35 per 1,000 after the free 1,000 a month).
  'places.editorialSummary',
].join(',')
/** Google's descriptions are a line or two; anything longer is cut at a word. */
const SUMMARY_MAX = 240
const TIMEOUT_MS = 5000
/** Google's point for a place can sit a little off the map's; further than this is another place. */
const MATCH_KM = 0.25

export type GoogleRatingOptions = { fetchImpl?: typeof fetch; timeoutMs?: number }

export function googleRatings(apiKey: string, options: GoogleRatingOptions = {}): RatingLookup {
  if (!apiKey) throw new Error('GOOGLE_PLACES_API_KEY is empty')
  const { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = options
  return {
    async find(venue) {
      const response = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': FIELDS,
        },
        body: JSON.stringify({
          textQuery: venue.name,
          pageSize: 3,
          languageCode: 'en',
          locationBias: { circle: { center: { latitude: venue.lat, longitude: venue.lng }, radius: 300 } },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) throw new Error(`Google Places answered ${response.status}`)
      const body = (await response.json()) as { places?: unknown }
      const places = Array.isArray(body.places) ? body.places : []
      for (const place of places) {
        const match = matchPlace(place, venue)
        if (match) return match
      }
      return null
    },
  }
}

type Raw = Record<string, unknown>

function obj(value: unknown): Raw | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : undefined
}

/** Google's place, read, when it's the same place as the venue; otherwise null. */
export function matchPlace(place: unknown, venue: LatLng & { name: string }): VenueRating | null {
  const p = obj(place)
  if (!p) return null
  const location = obj(p.location)
  const lat = location?.latitude
  const lng = location?.longitude
  if (typeof lat !== 'number' || typeof lng !== 'number') return null
  if (distanceKm(venue, { lat, lng }) > MATCH_KM) return null
  const name = obj(p.displayName)?.text
  if (typeof name !== 'string' || !sameName(name, venue.name)) return null

  const rating = typeof p.rating === 'number' && p.rating >= 1 && p.rating <= 5 ? Math.round(p.rating * 10) / 10 : null
  const count =
    typeof p.userRatingCount === 'number' && Number.isInteger(p.userRatingCount) && p.userRatingCount >= 0
      ? p.userRatingCount
      : null
  return {
    rating,
    ratingCount: rating === null ? null : count,
    priceLevel: PRICE_LEVEL[typeof p.priceLevel === 'string' ? p.priceLevel : ''] ?? null,
    priceRange: readPriceRange(p.priceRange),
    mapsUrl: readMapsUrl(p.googleMapsUri),
    summary: readSummary(p.editorialSummary),
  }
}

/** Google's short description as plain text on one line, or null when it has none. */
export function readSummary(value: unknown): string | null {
  const text = obj(value)?.text
  if (typeof text !== 'string') return null
  const line = text.replace(/\s+/g, ' ').trim()
  if (!line) return null
  if (line.length <= SUMMARY_MAX) return line
  const cut = line.slice(0, SUMMARY_MAX)
  const space = cut.lastIndexOf(' ')
  return `${(space > SUMMARY_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`
}

const PRICE_LEVEL: Record<string, string> = {
  PRICE_LEVEL_FREE: 'Free',
  PRICE_LEVEL_INEXPENSIVE: '$',
  PRICE_LEVEL_MODERATE: '$$',
  PRICE_LEVEL_EXPENSIVE: '$$$',
  PRICE_LEVEL_VERY_EXPENSIVE: '$$$$',
}

/** "$20–30" from Google's range in US dollars; other currencies and odd shapes are left out. */
export function readPriceRange(value: unknown): string | null {
  const range = obj(value)
  const units = (money: unknown) => {
    const m = obj(money)
    if (!m || m.currencyCode !== 'USD') return null
    const n = Number(m.units)
    return Number.isFinite(n) && n >= 0 && n < 10_000 ? Math.round(n) : null
  }
  const start = units(range?.startPrice)
  if (start === null) return null
  const end = range?.endPrice === undefined ? null : units(range.endPrice)
  if (end === null) return `$${start}+`
  return end > start ? `$${start}–${end}` : `$${start}`
}

/** Only a Google Maps link is kept, since it's shown as a link. */
function readMapsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return null
    const host = url.hostname
    if (host !== 'maps.google.com' && host !== 'www.google.com' && host !== 'google.com' && host !== 'goo.gl')
      return null
    return url.toString()
  } catch {
    return null
  }
}

const STOP = new Set(['the', 'and', 'of', 'a', 'at', 'on', 'in', 'restaurant', 'bar', 'cafe', 'grill', 'co'])

function words(name: string) {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !STOP.has(w))
}

/** Loose name match: one name's words all appear in the other ("Blue Plate" and "The Blue Plate Diner"). */
export function sameName(a: string, b: string): boolean {
  const wa = words(a)
  const wb = words(b)
  if (!wa.length || !wb.length) return a.trim().toLowerCase() === b.trim().toLowerCase()
  const [short, long] = wa.length <= wb.length ? [wa, new Set(wb)] : [wb, new Set(wa)]
  return short.every((w) => long.has(w))
}
