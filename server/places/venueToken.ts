import { createHmac, timingSafeEqual } from 'node:crypto'
import type { VenueFacts } from '../../domain/index.js'

/**
 * A venue from a search, signed by the server so a member (or their agent)
 * adds exactly what the search found: they can't change its point, its town
 * or what the map says about it, like claiming vegetarian options it doesn't
 * list. Tied to one meetup, and good for a day.
 */
export type SignedVenue = {
  meetupId: string
  placeId: string
  name: string
  address: string | null
  category: string | null
  lat: number
  lng: number
  townId: number
  facts: VenueFacts
}

const LIFETIME_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

export function signVenue(secret: string, venue: SignedVenue, now = Date.now()): string {
  // Rounded up to the hour, so the same search gives the same token for a while
  // and the screen can reuse what it already looked up for it.
  const exp = Math.ceil((now + LIFETIME_MS) / HOUR_MS) * HOUR_MS
  const body = Buffer.from(JSON.stringify({ ...venue, exp })).toString('base64url')
  return `${body}.${mac(secret, body)}`
}

/** The venue inside a token, or null when it's forged, altered, expired or for another meetup. */
export function readVenueToken(secret: string, token: string, meetupId: string, now = Date.now()): SignedVenue | null {
  const dot = token.lastIndexOf('.')
  if (dot <= 0) return null
  const body = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1))
  const expected = Buffer.from(mac(secret, body))
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let parsed: SignedVenue & { exp?: unknown }
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedVenue & { exp?: unknown }
  } catch {
    return null
  }
  if (typeof parsed.exp !== 'number' || parsed.exp < now) return null
  if (parsed.meetupId !== meetupId) return null
  const venue: SignedVenue & { exp?: unknown } = { ...parsed }
  delete venue.exp
  return venue
}

function mac(secret: string, body: string) {
  return createHmac('sha256', secret).update(`tiny-bee venue:${body}`).digest('base64url')
}
