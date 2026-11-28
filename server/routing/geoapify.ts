import type { LatLng, TravelTimeMatrix, TravelTimeProvider } from '../../domain/index.js'

/**
 * Real driving times from Geoapify's Route Matrix API, over plain fetch (no SDK).
 *
 * One POST answers sources x targets. Geoapify caps a call at 1,000 cells and
 * charges max(sources, targets) x min(sources, targets, 10) credits, so a
 * typical meetup (a handful of members x 15 finalists) costs well under 200 of
 * the free plan's 3,000 daily credits. Bigger matrices are split into calls
 * that each stay under the cap.
 *
 * Only coordinates go out: town points, plus a member's optional exact start
 * rounded to about 100 m. Never names or anything that identifies a member.
 */

const ENDPOINT = 'https://api.geoapify.com/v1/routematrix'
/** Geoapify's limit: sources x targets per call. */
export const MAX_CELLS = 1000
const TIMEOUT_MS = 8000

export type GeoapifyOptions = {
  fetchImpl?: typeof fetch
  /** Cells per call; lower only in tests. */
  maxCells?: number
  timeoutMs?: number
}

type Cell = { time?: number | null; source_index?: number; target_index?: number } | null

export function geoapifyTravelTimes(apiKey: string, options: GeoapifyOptions = {}): TravelTimeProvider {
  if (!apiKey) throw new Error('GEOAPIFY_API_KEY is empty')
  const { fetchImpl = fetch, maxCells = MAX_CELLS, timeoutMs = TIMEOUT_MS } = options
  const url = `${ENDPOINT}?apiKey=${encodeURIComponent(apiKey)}`

  async function call(sources: readonly LatLng[], targets: readonly LatLng[]): Promise<TravelTimeMatrix> {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'drive',
        // Geoapify takes [longitude, latitude].
        sources: sources.map((p) => ({ location: [p.lng, p.lat] })),
        targets: targets.map((p) => ({ location: [p.lng, p.lat] })),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      // The body can echo the request URL, which holds the key, so it isn't logged.
      throw new Error(`Geoapify route matrix answered ${response.status}`)
    }
    const body = (await response.json()) as { sources_to_targets?: unknown }
    const rows = body.sources_to_targets
    if (!Array.isArray(rows) || rows.length !== sources.length) {
      throw new Error('Geoapify route matrix sent an unexpected shape')
    }
    const matrix: TravelTimeMatrix = sources.map(() => targets.map(() => null))
    for (const [i, row] of rows.entries()) {
      if (!Array.isArray(row) || row.length !== targets.length) {
        throw new Error('Geoapify route matrix sent an unexpected shape')
      }
      for (const [j, raw] of (row as Cell[]).entries()) {
        const si = typeof raw?.source_index === 'number' ? raw.source_index : i
        const ti = typeof raw?.target_index === 'number' ? raw.target_index : j
        if (si !== i || ti !== j) throw new Error('Geoapify route matrix sent cells out of order')
        const seconds = raw?.time
        // Geoapify sends null when there is no route between the two.
        matrix[i]![j] = typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? seconds / 60 : null
      }
    }
    return matrix
  }

  return {
    async matrix(origins, destinations) {
      if (origins.length === 0 || destinations.length === 0) return origins.map(() => [])
      const sourceChunk = Math.min(origins.length, maxCells)
      const targetChunk = Math.max(1, Math.floor(maxCells / sourceChunk))
      const matrix: TravelTimeMatrix = origins.map(() => [])
      for (let s = 0; s < origins.length; s += sourceChunk) {
        const sources = origins.slice(s, s + sourceChunk)
        for (let t = 0; t < destinations.length; t += targetChunk) {
          const part = await call(sources, destinations.slice(t, t + targetChunk))
          for (const [i, row] of part.entries()) matrix[s + i]!.push(...row)
        }
      }
      return matrix
    },
  }
}
