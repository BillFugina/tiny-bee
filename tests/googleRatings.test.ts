import { describe, expect, it } from 'vitest'
import { googleRatings, matchPlace, readPriceRange, readSummary, sameName } from '../server/places/googleRatings.js'
import { signVenue } from '../server/places/venueToken.js'

const venue = { name: 'Leaf & Ladle', lat: 35.9, lng: -79.05 }
const place = (over: Record<string, unknown> = {}) => ({
  displayName: { text: 'Leaf and Ladle', languageCode: 'en' },
  location: { latitude: 35.9005, longitude: -79.0502 },
  rating: 4.56,
  userRatingCount: 1203,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  priceRange: { startPrice: { currencyCode: 'USD', units: '20' }, endPrice: { currencyCode: 'USD', units: '30' } },
  googleMapsUri: 'https://maps.google.com/?cid=123',
  editorialSummary: { text: 'Cozy  vegetarian cafe\nwith soups and salads.', languageCode: 'en' },
  ...over,
})

describe('Google ratings', () => {
  it('reads stars, count, price level and range from a matching place', () => {
    expect(matchPlace(place(), venue)).toEqual({
      rating: 4.6,
      ratingCount: 1203,
      priceLevel: '$$',
      priceRange: '$20–30',
      mapsUrl: 'https://maps.google.com/?cid=123',
      summary: 'Cozy vegetarian cafe with soups and salads.',
    })
  })

  it('refuses a place that is too far away or has another name', () => {
    expect(matchPlace(place({ location: { latitude: 35.92, longitude: -79.05 } }), venue)).toBeNull()
    expect(matchPlace(place({ displayName: { text: 'Burger Barn' } }), venue)).toBeNull()
    expect(matchPlace('nonsense', venue)).toBeNull()
  })

  it('leaves out odd values and links that are not Google Maps', () => {
    const odd = matchPlace(
      place({
        rating: 9,
        userRatingCount: -1,
        priceLevel: 'WHATEVER',
        googleMapsUri: 'https://evil.example/',
        editorialSummary: { text: '   ' },
      }),
      venue,
    )
    expect(odd).toEqual({
      rating: null,
      ratingCount: null,
      priceLevel: null,
      priceRange: '$20–30',
      mapsUrl: null,
      summary: null,
    })
  })

  it('matches names loosely but not blindly', () => {
    expect(sameName('The Blue Plate Diner', 'Blue Plate')).toBe(true)
    expect(sameName('Café Olé', 'Cafe Ole')).toBe(true)
    expect(sameName('Blue Plate', 'Red Plate')).toBe(false)
  })

  it('keeps a description to one short line', () => {
    expect(readSummary({ text: 'A diner.' })).toBe('A diner.')
    expect(readSummary({ text: 42 })).toBeNull()
    expect(readSummary(undefined)).toBeNull()
    const long = readSummary({ text: `${'word '.repeat(80)}end` })
    expect(long?.length).toBeLessThanOrEqual(241)
    expect(long?.endsWith('word…')).toBe(true)
  })

  it('formats price ranges in dollars only', () => {
    expect(readPriceRange({ startPrice: { currencyCode: 'USD', units: '50' } })).toBe('$50+')
    expect(readPriceRange({ startPrice: { currencyCode: 'EUR', units: '10' } })).toBeNull()
    expect(readPriceRange(undefined)).toBeNull()
  })

  it('asks Google once with the key in a header and only the fields it needs', async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      return new Response(JSON.stringify({ places: [place({ displayName: { text: 'Other' } }), place()] }))
    }) as unknown as typeof fetch
    const found = await googleRatings('key-123', { fetchImpl }).find(venue)
    expect(found?.rating).toBe(4.6)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe('https://places.googleapis.com/v1/places:searchText')
    const headers = seen[0]!.init.headers as Record<string, string>
    expect(headers['X-Goog-Api-Key']).toBe('key-123')
    expect(headers['X-Goog-FieldMask']).toContain('places.rating')
    expect(headers['X-Goog-FieldMask']).toContain('places.editorialSummary')
    expect(JSON.parse(seen[0]!.init.body as string)).toMatchObject({ textQuery: 'Leaf & Ladle' })
  })

  it('throws on an error answer so the caller can blank that venue', async () => {
    const fetchImpl = (async () => new Response('no', { status: 403 })) as unknown as typeof fetch
    await expect(googleRatings('k', { fetchImpl }).find(venue)).rejects.toThrow('403')
  })
})

describe('venue tokens', () => {
  it('stay the same within the hour, so ratings for them can be reused', () => {
    const v = {
      meetupId: 'm1',
      placeId: 'p1',
      name: 'X',
      address: null,
      category: null,
      lat: 1,
      lng: 2,
      townId: 1,
      facts: {},
    }
    const hour = 60 * 60 * 1000
    expect(signVenue('s', v, 10 * hour + 1000)).toBe(signVenue('s', v, 10 * hour + 50 * 60 * 1000))
  })
})
