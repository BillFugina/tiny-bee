import { describe, expect, it } from 'vitest'
import { publicName } from '../server/meetups/meetups.js'

describe('publicName', () => {
  it('keeps an ordinary display name', () => {
    expect(publicName('  Bill  ')).toBe('Bill')
  })

  it('drops a blank name or one that is an email address', () => {
    expect(publicName('')).toBeNull()
    expect(publicName('   ')).toBeNull()
    expect(publicName('pat@example.com')).toBeNull()
  })
})
