import { createHash } from 'node:crypto'
import { env } from '../env.js'
import { googleRatings, type RatingLookup } from './googleRatings.js'
import { geoapifyVenueSearch, type VenueSearch } from './venues.js'

export type VenueTools = {
  /** Geoapify venue search, or null without GEOAPIFY_API_KEY (members can still add places by name). */
  search: VenueSearch | null
  /** Google ratings and prices, or null without GOOGLE_PLACES_API_KEY. */
  ratings: RatingLookup | null
  /** Signs search results so they can't be altered on the way back. */
  secret: string
}

let built: { key: string; secret: string; tools: VenueTools } | undefined

/** Venue search and the signing secret, built once per function instance. Null when env is misconfigured. */
export function configuredVenues(): VenueTools | null {
  let key: string | undefined
  let googleKey: string | undefined
  let authSecret: string
  try {
    const e = env()
    key = e.GEOAPIFY_API_KEY
    googleKey = e.GOOGLE_PLACES_API_KEY
    authSecret = e.BETTER_AUTH_SECRET
  } catch {
    return null // Misconfigured env shows up elsewhere.
  }
  // A key of its own, derived from the auth secret, so a venue token can never pass for anything else.
  const secret = createHash('sha256').update(`tiny-bee venue tokens\n${authSecret}`).digest('base64url')
  const cacheKey = `${key ?? ''}\n${googleKey ?? ''}`
  if (built && built.key === cacheKey && built.secret === secret) return built.tools
  const tools: VenueTools = {
    search: key ? geoapifyVenueSearch(key) : null,
    ratings: googleKey ? googleRatings(googleKey) : null,
    secret,
  }
  built = { key: cacheKey, secret, tools }
  return tools
}
