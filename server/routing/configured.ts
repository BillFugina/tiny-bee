import type { TravelTimeProvider } from '../../domain/index.js'
import type { Db } from '../db/client.js'
import { env } from '../env.js'
import { cachedTravelTimes } from './cache.js'
import { geoapifyTravelTimes } from './geoapify.js'

let built: { key: string; db: Db; provider: TravelTimeProvider } | undefined

/**
 * Real drive times when GEOAPIFY_API_KEY is set, built once per function
 * instance and backed by the travel_time cache. Null otherwise, and the app
 * falls back to estimates from straight-line distance.
 */
export function configuredTravelTimes(db: Db): TravelTimeProvider | null {
  let key: string | undefined
  try {
    key = env().GEOAPIFY_API_KEY
  } catch {
    return null // Misconfigured env shows up elsewhere.
  }
  if (!key) return null
  if (built && built.key === key && built.db === db) return built.provider
  const provider = cachedTravelTimes(db, geoapifyTravelTimes(key))
  built = { key, db, provider }
  return provider
}
