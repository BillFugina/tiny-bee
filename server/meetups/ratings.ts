import { TRPCError } from '@trpc/server'
import type { LatLng } from '../../domain/index.js'
import type { VenueRatingsInput } from '../../shared/schemas.js'
import type { Db } from '../db/client.js'
import type { VenueTools } from '../places/configuredVenues.js'
import { rateLimiter } from '../places/address.js'
import type { VenueRating } from '../places/googleRatings.js'
import { readVenueToken } from '../places/venueToken.js'
import { requireMember } from './members.js'
import { listItems } from './shortlist.js'

type Allow = (userId: string, lookups: number) => boolean

/** Google bills each lookup, so a member gets a few pages of venues a minute, counted per venue. */
const ratingLookups = rateLimiter({ limit: 60, windowMs: 60_000 })
const defaultAllow: Allow = (userId, lookups) => ratingLookups.take(userId, lookups)

type Wanted = LatLng & { key: string; name: string }

/**
 * Google's stars and prices for venues on screen: search results by their
 * signed tokens, and shortlisted venues that came from a search. A venue a
 * member typed in sits at its town's center, too far from the real place to
 * match, so it gets none. Each venue is looked up on its own, so one failure
 * only blanks that one. Nothing is stored: Google's terms don't allow it.
 */
export async function venueRatings(
  db: Db,
  tools: VenueTools | null | undefined,
  input: VenueRatingsInput,
  userId: string,
  allow: Allow = defaultAllow,
): Promise<{ ratings: Record<string, VenueRating | null> }> {
  await requireMember(db, input.meetupId, userId)
  const lookup = tools?.ratings
  if (!lookup) return { ratings: {} }

  const wanted: Wanted[] = []
  for (const token of input.venueTokens) {
    const venue = readVenueToken(tools.secret, token, input.meetupId)
    if (venue) wanted.push({ key: venue.placeId, name: venue.name, lat: venue.lat, lng: venue.lng })
  }
  if (input.itemIds.length) {
    const ids = new Set(input.itemIds)
    for (const item of await listItems(db, input.meetupId)) {
      if (!ids.has(item.id) || item.kind !== 'venue' || !item.venuePlaceId || !item.venueName) continue
      wanted.push({ key: item.id, name: item.venueName, lat: item.lat, lng: item.lng })
    }
  }
  if (!wanted.length) return { ratings: {} }
  if (!allow(userId, wanted.length)) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many rating lookups at once. Try again soon.' })
  }

  const found = await Promise.all(
    wanted.map(async (w) => {
      try {
        return [w.key, await lookup.find(w)] as const
      } catch (err) {
        console.warn('Google rating lookup failed:', err instanceof Error ? err.message : err)
        return [w.key, null] as const
      }
    }),
  )
  return { ratings: Object.fromEntries(found) }
}
