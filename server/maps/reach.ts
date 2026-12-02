import type { LatLng } from '../../domain/index.js'

/**
 * Drive-reach areas (isochrones): everywhere a member can drive to within
 * their limit. Drawn on the fair towns map so people can see why those towns
 * came up. Behind this small interface so the provider can change: Google's
 * Isochrones API is still in preview, and Geoapify's isolines are the
 * fallback if Google pulls it.
 *
 * Only a town's point and a number of minutes go out, never a name or a
 * member's exact address. Nothing is stored: each area is drawn when asked.
 */

/** GeoJSON MultiPolygon coordinates: polygons of rings of [longitude, latitude]. */
export type ReachArea = { type: 'MultiPolygon'; coordinates: number[][][][] }

export interface ReachProvider {
  /** Who draws the areas, for the credit under the map. */
  source: 'google' | 'geoapify'
  /** The longest drive this provider can draw, in minutes. Longer limits are drawn at this. */
  maxMinutes: number
  /** Everywhere reachable by car from `origin` within `minutes`. */
  area(origin: LatLng, minutes: number): Promise<ReachArea>
}

export type ReachOptions = { fetchImpl?: typeof fetch; timeoutMs?: number }

const TIMEOUT_MS = 8000
/** About a metre. Plenty for a shaded area, and it keeps the payload small. */
const DECIMALS = 5

const GOOGLE_ENDPOINT = 'https://isochrones.googleapis.com/v1/isochrones:generate'
/** Google's cap for a driving isochrone (3,600 seconds). */
export const GOOGLE_MAX_MINUTES = 60

/** Google's Isochrones API (pre-GA preview). Bills nothing during the preview. */
export function googleReach(apiKey: string, options: ReachOptions = {}): ReachProvider {
  if (!apiKey) throw new Error('Google isochrones key is empty')
  const { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = options
  return {
    source: 'google',
    maxMinutes: GOOGLE_MAX_MINUTES,
    async area(origin, minutes) {
      const seconds = Math.round(clampMinutes(minutes, GOOGLE_MAX_MINUTES) * 60)
      const response = await fetchImpl(GOOGLE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey },
        body: JSON.stringify({
          location: { latitude: origin.lat, longitude: origin.lng },
          travelDuration: `${seconds}s`,
          travelMode: 'DRIVE',
          travelDirection: 'FROM',
          routingPreference: 'TRAFFIC_UNAWARE',
          polygonFidelity: 'LOW',
          enableSmoothing: true,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) throw new Error(`Google isochrones answered ${response.status}`)
      const body = (await response.json()) as { isochrone?: { geoJson?: unknown } }
      return toMultiPolygon(body.isochrone?.geoJson)
    },
  }
}

const GEOAPIFY_ENDPOINT = 'https://api.geoapify.com/v1/isoline'

/**
 * Geoapify's Isoline API, the fallback. Its free plan only draws short drives,
 * so `maxMinutes` should match the plan the key is on.
 */
export function geoapifyReach(apiKey: string, options: ReachOptions & { maxMinutes?: number } = {}): ReachProvider {
  if (!apiKey) throw new Error('GEOAPIFY_API_KEY is empty')
  const { fetchImpl = fetch, timeoutMs = TIMEOUT_MS, maxMinutes = 60 } = options
  return {
    source: 'geoapify',
    maxMinutes,
    async area(origin, minutes) {
      const seconds = Math.round(clampMinutes(minutes, maxMinutes) * 60)
      const params = new URLSearchParams({
        lat: String(origin.lat),
        lon: String(origin.lng),
        type: 'time',
        mode: 'drive',
        range: String(seconds),
        apiKey,
      })
      const response = await fetchImpl(`${GEOAPIFY_ENDPOINT}?${params}`, { signal: AbortSignal.timeout(timeoutMs) })
      // The body can echo the request URL, which holds the key, so it isn't logged.
      if (!response.ok) throw new Error(`Geoapify isoline answered ${response.status}`)
      return toMultiPolygon(await response.json())
    },
  }
}

function clampMinutes(minutes: number, max: number) {
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('A reach area needs a positive drive time')
  return Math.min(minutes, max)
}

/**
 * Any GeoJSON a provider sends (a geometry, a Feature or a FeatureCollection,
 * of polygons) as one MultiPolygon with rounded coordinates. Throws on
 * anything else, so a surprise shape shows as "couldn't draw" rather than a
 * broken map.
 */
export function toMultiPolygon(geo: unknown): ReachArea {
  const polygons: number[][][][] = []
  collect(geo, polygons, 0)
  if (polygons.length === 0) throw new Error('The reach area had no polygons')
  return { type: 'MultiPolygon', coordinates: polygons }
}

function collect(geo: unknown, out: number[][][][], depth: number) {
  if (depth > 3 || !geo || typeof geo !== 'object') throw new Error('The reach area had an unexpected shape')
  const g = geo as { type?: unknown; coordinates?: unknown; geometry?: unknown; features?: unknown }
  switch (g.type) {
    case 'FeatureCollection':
      if (!Array.isArray(g.features)) throw new Error('The reach area had an unexpected shape')
      for (const f of g.features) collect(f, out, depth + 1)
      return
    case 'Feature':
      collect(g.geometry, out, depth + 1)
      return
    case 'Polygon':
      out.push(polygon(g.coordinates))
      return
    case 'MultiPolygon':
      if (!Array.isArray(g.coordinates)) throw new Error('The reach area had an unexpected shape')
      for (const p of g.coordinates) out.push(polygon(p))
      return
    default:
      throw new Error('The reach area had an unexpected shape')
  }
}

function polygon(rings: unknown): number[][][] {
  if (!Array.isArray(rings) || rings.length === 0) throw new Error('The reach area had an unexpected shape')
  return rings.map((ring) => {
    if (!Array.isArray(ring) || ring.length < 4) throw new Error('The reach area had an unexpected shape')
    return ring.map((point) => {
      if (!Array.isArray(point) || point.length < 2) throw new Error('The reach area had an unexpected shape')
      const [lng, lat] = point
      if (typeof lng !== 'number' || typeof lat !== 'number' || !Number.isFinite(lng) || !Number.isFinite(lat)) {
        throw new Error('The reach area had an unexpected shape')
      }
      return [round(lng), round(lat)]
    })
  })
}

function round(n: number) {
  const f = 10 ** DECIMALS
  return Math.round(n * f) / f
}
