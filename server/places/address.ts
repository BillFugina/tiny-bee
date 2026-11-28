import type { LatLng } from '../../domain/index.js'

/**
 * Address search for a member's optional exact start, from Geoapify's Address
 * Autocomplete API over plain fetch (no SDK). It runs on the server so the key
 * never reaches a browser and Geoapify never sees a member's IP address.
 *
 * Each lookup costs 1 credit from the same free 3,000 a day as drive times, so
 * the browser debounces typing and waits for a few characters, and each member
 * is held to a modest rate (see rateLimiter).
 */

export type AddressSuggestion = LatLng & { label: string }

export interface AddressSearch {
  /** Addresses matching the text, near a point (the member's starting town). */
  suggest(text: string, near: LatLng): Promise<AddressSuggestion[]>
}

const ENDPOINT = 'https://api.geoapify.com/v1/geocode/autocomplete'
const TIMEOUT_MS = 5000
/** Geoapify suggests 5 to 8 suggestions as the useful range. */
export const SUGGESTION_LIMIT = 6
/** How far from the starting town an exact start may be, in km. */
export const EXACT_START_RADIUS_KM = 60

export type GeoapifyAddressOptions = {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

type Result = { formatted?: unknown; lat?: unknown; lon?: unknown }

export function geoapifyAddressSearch(apiKey: string, options: GeoapifyAddressOptions = {}): AddressSearch {
  if (!apiKey) throw new Error('GEOAPIFY_API_KEY is empty')
  const { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = options

  return {
    async suggest(text, near) {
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
      const response = await fetchImpl(`${ENDPOINT}?${params}`, { signal: AbortSignal.timeout(timeoutMs) })
      if (!response.ok) {
        // The body can echo the request URL, which holds the key and the typed address, so it isn't logged.
        throw new Error(`Geoapify autocomplete answered ${response.status}`)
      }
      const body = (await response.json()) as { results?: unknown }
      if (!Array.isArray(body.results)) throw new Error('Geoapify autocomplete sent an unexpected shape')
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
    },
  }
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
