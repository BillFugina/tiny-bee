import { createHash } from 'node:crypto'
import { env } from '../env.js'
import { geoapifyVenueSearch, type VenueSearch } from './venues.js'

export type VenueTools = {
  /** Geoapify venue search, or null without GEOAPIFY_API_KEY (members can still add places by name). */
  search: VenueSearch | null
  /** Signs search results so they can't be altered on the way back. */
  secret: string
}

let built: { key: string; secret: string; tools: VenueTools } | undefined

/** Venue search and the signing secret, built once per function instance. Null when env is misconfigured. */
export function configuredVenues(): VenueTools | null {
  let key: string | undefined
  let authSecret: string
  try {
    const e = env()
    key = e.GEOAPIFY_API_KEY
    authSecret = e.BETTER_AUTH_SECRET
  } catch {
    return null // Misconfigured env shows up elsewhere.
  }
  // A key of its own, derived from the auth secret, so a venue token can never pass for anything else.
  const secret = createHash('sha256').update(`tiny-bee venue tokens\n${authSecret}`).digest('base64url')
  if (built && built.key === (key ?? '') && built.secret === secret) return built.tools
  const tools: VenueTools = { search: key ? geoapifyVenueSearch(key) : null, secret }
  built = { key: key ?? '', secret, tools }
  return tools
}
