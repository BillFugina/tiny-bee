import { describe, expect, it } from 'vitest'
import {
  addressLookupText,
  geoapifyAddressSearch,
  rateLimiter,
  roundExactStart,
  SUGGESTION_LIMIT,
} from '../server/places/address.js'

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

describe('addressLookupText', () => {
  it('drops apartment, unit and suite numbers, which map data does not have', () => {
    expect(addressLookupText('100 Avery #109, Chapel Hill, NC 27517, USA')).toBe(
      '100 Avery, Chapel Hill, NC 27517, USA',
    )
    expect(addressLookupText('12 Oak St Apt 4B, Durham, NC')).toBe('12 Oak St, Durham, NC')
    expect(addressLookupText('12 Oak St, Unit 7, Durham')).toBe('12 Oak St, Durham')
    expect(addressLookupText('500 Main St Suite 200, Cary')).toBe('500 Main St, Cary')
    expect(addressLookupText('500 Main St, Ste. 12, Cary')).toBe('500 Main St, Cary')
    expect(addressLookupText('9 Elm Rd # 3, Apex')).toBe('9 Elm Rd, Apex')
  })

  it('leaves states, street names and plain addresses alone', () => {
    expect(addressLookupText('1 Main St, Orlando, FL 32801')).toBe('1 Main St, Orlando, FL 32801')
    expect(addressLookupText('3 Ste Genevieve Ave, Saint Louis, MO')).toBe('3 Ste Genevieve Ave, Saint Louis, MO')
    expect(addressLookupText('  1 Main   St ,Raleigh ')).toBe('1 Main St, Raleigh')
  })
})

describe('geoapifyAddressSearch with a whole pasted address', () => {
  /** Answers each Geoapify endpoint from its own queue and records what was asked. */
  function scriptedFetch(answers: Record<'autocomplete' | 'search', (() => Response | Promise<Response>)[]>) {
    const urls: URL[] = []
    const impl = (async (input: string | URL | Request) => {
      const url = new URL(String(input))
      urls.push(url)
      const which = url.pathname.endsWith('/search') ? 'search' : 'autocomplete'
      const next = answers[which].shift()
      if (!next) throw new Error(`unexpected ${which} call`)
      return next()
    }) as typeof fetch
    return { impl, urls }
  }
  const json = (body: unknown) => () =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  const timeout = () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
  const chapelHill = {
    formatted: '100 Avery Ave, Chapel Hill, NC 27517, United States of America',
    lat: 35.9,
    lon: -79.0,
  }

  it('looks the address up without its unit number', async () => {
    const { impl, urls } = scriptedFetch({ autocomplete: [json({ results: [chapelHill] })], search: [] })
    const found = await geoapifyAddressSearch('k3y', { fetchImpl: impl }).suggest(
      '100 Avery #109, Chapel Hill, NC 27517, USA',
      raleigh,
    )
    expect(found).toEqual([{ label: chapelHill.formatted, lat: 35.9, lng: -79.0 }])
    expect(urls[0]!.searchParams.get('text')).toBe('100 Avery, Chapel Hill, NC 27517, USA')
  })

  it('tries a plain search when autocomplete finds nothing for a whole address', async () => {
    const { impl, urls } = scriptedFetch({
      autocomplete: [json({ results: [] })],
      search: [json({ results: [chapelHill] })],
    })
    const found = await geoapifyAddressSearch('k3y', { fetchImpl: impl }).suggest(
      '100 Avery #109, Chapel Hill, NC 27517, USA',
      raleigh,
    )
    expect(found.map((s) => s.label)).toEqual([chapelHill.formatted])
    const search = urls[1]!
    expect(search.origin + search.pathname).toBe('https://api.geoapify.com/v1/geocode/search')
    expect(search.searchParams.get('text')).toBe('100 Avery, Chapel Hill, NC 27517, USA')
    expect(search.searchParams.get('filter')).toBe('circle:-78.6382,35.7796,60000')
  })

  it("doesn't spend a search on half-typed text", async () => {
    const { impl, urls } = scriptedFetch({ autocomplete: [json({ results: [] })], search: [] })
    expect(await geoapifyAddressSearch('k3y', { fetchImpl: impl }).suggest('100 Av', raleigh)).toEqual([])
    expect(urls).toHaveLength(1)
  })

  it('tries once more after a timeout, then gives up', async () => {
    const once = scriptedFetch({ autocomplete: [timeout, json({ results: [chapelHill] })], search: [] })
    const found = await geoapifyAddressSearch('k3y', { fetchImpl: once.impl }).suggest(
      '100 Avery Ave, Chapel Hill',
      raleigh,
    )
    expect(found).toHaveLength(1)
    const twice = scriptedFetch({ autocomplete: [timeout, timeout], search: [] })
    await expect(
      geoapifyAddressSearch('k3y', { fetchImpl: twice.impl }).suggest('100 Avery Ave, Chapel Hill', raleigh),
    ).rejects.toThrow(/timeout/)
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
