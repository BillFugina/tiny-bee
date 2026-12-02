import { env } from '../env.js'
import { geoapifyReach, googleReach, type ReachProvider } from './reach.js'

export type MapTools = {
  /** What the browser needs to draw a Google map, or null without GOOGLE_MAPS_BROWSER_KEY. */
  browser: { key: string; mapId: string | null } | null
  /** Drive-reach areas, or null when off or without a key. */
  reach: ReachProvider | null
}

let built: { key: string; tools: MapTools } | undefined

/** Map settings and the reach provider, built once per function instance. Null when env is misconfigured. */
export function configuredMaps(): MapTools | null {
  let e
  try {
    e = env()
  } catch {
    return null // Misconfigured env shows up elsewhere.
  }
  const provider = e.MAP_REACH_PROVIDER ?? 'google'
  const googleKey = e.GOOGLE_ISOCHRONES_API_KEY ?? e.GOOGLE_PLACES_API_KEY
  const cacheKey = [e.GOOGLE_MAPS_BROWSER_KEY, e.GOOGLE_MAPS_MAP_ID, provider, googleKey, e.GEOAPIFY_API_KEY].join('\n')
  if (built?.key === cacheKey) return built.tools
  let reach: ReachProvider | null = null
  if (provider === 'google' && googleKey) reach = googleReach(googleKey)
  else if (provider === 'geoapify' && e.GEOAPIFY_API_KEY) reach = geoapifyReach(e.GEOAPIFY_API_KEY)
  const tools: MapTools = {
    browser: e.GOOGLE_MAPS_BROWSER_KEY ? { key: e.GOOGLE_MAPS_BROWSER_KEY, mapId: e.GOOGLE_MAPS_MAP_ID ?? null } : null,
    reach,
  }
  built = { key: cacheKey, tools }
  return tools
}
