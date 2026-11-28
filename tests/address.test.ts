import { describe, expect, it } from 'vitest'
import { geoapifyAddressSearch, rateLimiter, roundExactStart, SUGGESTION_LIMIT } from '../server/places/address.js'

const raleigh = { lat: 35.7796, lng: -78.6382 }

function fakeFetch(body: unknown, status = 200) {
  const urls: URL[] = []
  const impl = (async (input: string | URL | Request) => {
    urls.push(new URL(String(input)))
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return { impl, urls }
}

describe('geoapifyAddressSearch', () => {
  it('asks for addresses around the town and keeps only usable results', async () => {
    const { impl, urls } = fakeFetch({
      results: [
        { formatted: '1 Main St, Raleigh, NC 27601, United States', lat: 35.78, lon: -78.64 },
        { formatted: '  ', lat: 35.7, lon: -78.6 },
        { formatted: 'No point', lat: null, lon: -78.6 },
        { formatted: '2 Oak Ave, Raleigh, NC', lat: 35.79, lon: -78.65 },
      ],
    })
    const found = await geoapifyAddressSearch('k3y', { fetchImpl: impl }).suggest('1 Main', raleigh)
    expect(found).toEqual([
      { label: '1 Main St, Raleigh, NC 27601, United States', lat: 35.78, lng: -78.64 },
      { label: '2 Oak Ave, Raleigh, NC', lat: 35.79, lng: -78.65 },
    ])
    const url = urls[0]!
    expect(url.origin + url.pathname).toBe('https://api.geoapify.com/v1/geocode/autocomplete')
    expect(url.searchParams.get('text')).toBe('1 Main')
    expect(url.searchParams.get('format')).toBe('json')
    expect(url.searchParams.get('limit')).toBe(String(SUGGESTION_LIMIT))
    // Geoapify takes longitude first.
    expect(url.searchParams.get('filter')).toBe('circle:-78.6382,35.7796,60000')
    expect(url.searchParams.get('bias')).toBe('proximity:-78.6382,35.7796')
    expect(url.searchParams.get('apiKey')).toBe('k3y')
  })

  it('throws on an error status or an unexpected shape, without echoing the key', async () => {
    const down = fakeFetch({ message: 'nope' }, 401)
    await expect(geoapifyAddressSearch('k3y', { fetchImpl: down.impl }).suggest('1 Main', raleigh)).rejects.toThrow(
      /^Geoapify autocomplete answered 401$/,
    )
    const odd = fakeFetch({ features: [] })
    await expect(geoapifyAddressSearch('k3y', { fetchImpl: odd.impl }).suggest('1 Main', raleigh)).rejects.toThrow(
      /unexpected shape/,
    )
  })

  it('refuses an empty key', () => {
    expect(() => geoapifyAddressSearch('')).toThrow()
  })
})

describe('roundExactStart', () => {
  it('rounds to 3 decimals, about 100 m', () => {
    expect(roundExactStart({ lat: 35.779649, lng: -78.638249 })).toEqual({ lat: 35.78, lng: -78.638 })
  })
})

describe('rateLimiter', () => {
  it('allows up to the limit per key within the window, then again once it passes', () => {
    let t = 0
    const limiter = rateLimiter({ limit: 2, windowMs: 1000, now: () => t })
    expect(limiter.take('a')).toBe(true)
    expect(limiter.take('a')).toBe(true)
    expect(limiter.take('a')).toBe(false)
    expect(limiter.take('b')).toBe(true)
    t = 1000
    expect(limiter.take('a')).toBe(true)
  })

  it('counts a batch as that many lookups, and records none when it would go over', () => {
    const limiter = rateLimiter({ limit: 5, windowMs: 1000, now: () => 0 })
    expect(limiter.take('a', 4)).toBe(true)
    expect(limiter.take('a', 2)).toBe(false)
    expect(limiter.take('a', 1)).toBe(true)
    expect(limiter.take('a')).toBe(false)
  })
})
