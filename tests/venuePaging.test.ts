import { describe, expect, it } from 'vitest'
import { nextVenueStep, PHONE_VENUE_STEP, venuesOnScreen } from '../src/lib/venuePaging.js'

describe('venue paging on phones', () => {
  it('starts a phone with a few venues and shows every loaded one on wider screens', () => {
    expect(venuesOnScreen(10, PHONE_VENUE_STEP, true)).toBe(5)
    expect(venuesOnScreen(10, PHONE_VENUE_STEP, false)).toBe(10)
    expect(venuesOnScreen(3, PHONE_VENUE_STEP, true)).toBe(3)
  })

  it('shows the rest of a loaded page before loading another', () => {
    expect(nextVenueStep({ loaded: 10, revealed: 5, phone: true, canLoadMore: true })).toBe('reveal')
    expect(nextVenueStep({ loaded: 10, revealed: 10, phone: true, canLoadMore: true })).toBe('load')
    expect(nextVenueStep({ loaded: 10, revealed: 5, phone: false, canLoadMore: true })).toBe('load')
  })

  it('offers nothing more once every venue is on screen and the search has no more', () => {
    expect(nextVenueStep({ loaded: 10, revealed: 10, phone: true, canLoadMore: false })).toBe('none')
    expect(nextVenueStep({ loaded: 4, revealed: 5, phone: true, canLoadMore: false })).toBe('none')
    expect(nextVenueStep({ loaded: 10, revealed: 5, phone: false, canLoadMore: false })).toBe('none')
  })
})
