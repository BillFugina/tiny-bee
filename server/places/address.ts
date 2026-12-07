import type { LatLng } from '../../domain/index.js'

/**
 * Address search for a member's optional exact start, from Geoapify's Address
 * Autocomplete API over plain fetch (no SDK). It runs on the server so the key
 * never reaches a browser and Geoapify never sees a member's IP address.
 *
 * Each call costs 1 credit from the same free 3,000 a day as drive times, so
 * the browser debounces typing and waits for a few characters, and each member
 * is held to a modest rate (see rateLimiter). A lookup that finds nothing for
 * what looks like a whole address tries a plain search too, and a timeout is
 * tried once more, so one lookup can cost a few credits.
 */

export type AddressSuggestion = LatLng & { label: string }

export interface AddressSearch {
  /** Addresses matching the text, near a point (the member's starting town). */
  suggest(text: string, near: LatLng): Promise<AddressSuggestion[]>
}

const AUTOCOMPLETE = 'https://api.geoapify.com/v1/geocode/autocomplete'
const SEARCH = 'https://api.geoapify.com/v1/geocode/search'
const TIMEOUT_MS = 6000
/** Geoapify suggests 5 to 8 suggestions as the useful range. */
export const SUGGESTION_LIMIT = 6
/** How far from the starting town an exact start may be, in km. */
export const EXACT_START_RADIUS_KM = 60

export type GeoapifyAddressOptions = {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

type Result = { formatted?: unknown; lat?: unknown; lon?: unknown }

/**
 * Apartment, unit and suite numbers ("#109", "Apt 4B", "Suite 200") aren't in
 * map data, and they can keep a lookup from matching the building at all. A
 * point within about 100 m doesn't need them, so they're dropped before the
 * text goes to Geoapify. "FL" is left alone: it's also a state.
 */
const UNIT =
  /\s*,?\s*(?:#\s*[a-z0-9][\w-]*|\b(?:apt|apartment|unit|suite|ste|rm|room|bldg|building|floor)\b\.?\s*#?\s*(?:\d[\w-]*|[a-z]\b))/gi

/** The typed address as it's looked up: no unit number, tidy commas and spaces. */
export function addressLookupText(text: string): string {
  return text
    .replace(UNIT, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
}

export function geoapifyAddressSearch(apiKey: string, options: GeoapifyAddressOptions = {}): AddressSearch {
  if (!apiKey) throw new Error('GEOAPIFY_API_KEY is empty')
  const { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = options

  async function lookup(endpoint: string, text: string, near: LatLng): Promise<AddressSuggestion[]> {
    const params = new URLSearchParams({
      text,
      format: 'json',
      limit: String(SUGGESTION_LIMIT),
      lang: 'en',
      // Only addresses around the member's town, closest first. Geoapify takes lon,lat.
      filter: `circle:${near.lng},${near.lat},${EXACT_START_RADIUS_KM * 1000}`,
      bias: `proximity:${near.lng},${near.lat}`,
      apiKey,
    })
    const name = endpoint === SEARCH ? 'search' : 'autocomplete'
    const response = await fetchImpl(`${endpoint}?${params}`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) {
      // The body can echo the request URL, which holds the key and the typed address, so it isn't logged.
      throw new GeoapifyError(`Geoapify ${name} answered ${response.status}`, response.status >= 500)
    }
    const body = (await response.json()) as { results?: unknown }
    if (!Array.isArray(body.results)) throw new GeoapifyError(`Geoapify ${name} sent an unexpected shape`, false)
    const suggestions: AddressSuggestion[] = []
    for (const raw of body.results as Result[]) {
      const { formatted, lat, lon } = raw ?? {}
      if (typeof formatted !== 'string' || !formatted.trim()) continue
      if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
        continue
      }
      suggestions.push({ label: formatted.trim(), lat, lng: lon })
    }
    return suggestions.slice(0, SUGGESTION_LIMIT)
  }

  /** One more try after a timeout or a server error: Geoapify is usually quick, and a slow answer is often a blip. */
  async function withRetry(endpoint: string, text: string, near: LatLng) {
    try {
      return await lookup(endpoint, text, near)
    } catch (error) {
      if (!isTransient(error)) throw error
      return lookup(endpoint, text, near)
    }
  }

  return {
    async suggest(typed, near) {
      const text = addressLookupText(typed) || typed.trim()
      const found = await withRetry(AUTOCOMPLETE, text, near)
      if (found.length || !looksWhole(text)) return found
      // Autocomplete is tuned for half-typed text; a full pasted address matches better in a plain search.
      return withRetry(SEARCH, text, near)
    },
  }
}

/** A house number and a few words, like "100 Avery Ave, Chapel Hill": worth a plain search when autocomplete misses. */
function looksWhole(text: string): boolean {
  return /\d/.test(text) && text.split(/[\s,]+/).filter(Boolean).length >= 3
}

class GeoapifyError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message)
  }
}

function isTransient(error: unknown): boolean {
  if (error instanceof GeoapifyError) return error.transient
  // fetch's own failures: a timeout (TimeoutError), an abort, or a dropped connection (TypeError).
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || error.name === 'AbortError' || error instanceof TypeError)
  )
}

/** 3 decimals is about 100 m: close enough for drive times, too coarse to name a house. */
export function roundExactStart(p: LatLng): LatLng {
  const round = (n: number) => Math.round(n * 1000) / 1000
  return { lat: round(p.lat), lng: round(p.lng) }
}

/**
 * A per-user cap on lookups within one function instance. Serverless
 * instances don't share it, so it's a brake on runaway typing or a script,
 * not a hard quota; Geoapify's own daily limit is the backstop.
 */
export function rateLimiter({
  limit,
  windowMs,
  now = () => Date.now(),
}: {
  limit: number
  windowMs: number
  now?: () => number
}) {
  const hits = new Map<string, number[]>()
  return {
    /** Records `count` lookups (default 1) and says whether they're allowed; none are recorded when not. */
    take(key: string, count = 1): boolean {
      const t = now()
      const recent = (hits.get(key) ?? []).filter((at) => t - at < windowMs)
      if (recent.length + count > limit) {
        hits.set(key, recent)
        return false
      }
      for (let i = 0; i < count; i++) recent.push(t)
      hits.set(key, recent)
      // Keep the map from growing without bound on a long-lived instance.
      if (hits.size > 5000) {
        for (const [k, times] of hits) if (times.every((at) => t - at >= windowMs)) hits.delete(k)
      }
      return true
    },
  }
}

/**
 * The one per-member cap on address lookups, shared by the page's search box
 * and the planner and agent tools, so no path is an uncapped way around it.
 * A debounced search box stays well under it.
 */
export const addressLookups = rateLimiter({ limit: 30, windowMs: 60_000 })
