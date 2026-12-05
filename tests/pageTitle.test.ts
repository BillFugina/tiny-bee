import { describe, expect, it } from 'vitest'
import { pageTitle } from '../src/lib/pageTitle.js'

describe('pageTitle', () => {
  it('puts the page name before the site name', () => {
    expect(pageTitle('Saturday lunch')).toBe('Saturday lunch · Tiny Bee')
  })

  it('falls back to the site name when there is no name yet', () => {
    expect(pageTitle()).toBe('Tiny Bee')
    expect(pageTitle(null)).toBe('Tiny Bee')
    expect(pageTitle('   ')).toBe('Tiny Bee')
  })
})
