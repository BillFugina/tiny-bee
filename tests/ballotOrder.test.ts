import { describe, expect, it } from 'vitest'
import { shuffledForMember, startingRanking } from '../src/lib/ballotOrder.js'

const places = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']

describe('ballot starting order', () => {
  it('keeps every place exactly once', () => {
    const order = shuffledForMember(places, 'meetup-1', 'user-1')
    expect([...order].sort()).toEqual(places)
  })

  it('gives the same member the same order every time', () => {
    expect(shuffledForMember(places, 'meetup-1', 'user-1')).toEqual(shuffledForMember(places, 'meetup-1', 'user-1'))
  })

  it('does not change the list it was given', () => {
    const copy = [...places]
    shuffledForMember(copy, 'meetup-1', 'user-1')
    expect(copy).toEqual(places)
  })

  it('gives different members different orders', () => {
    const orders = new Set(
      Array.from({ length: 20 }, (_, i) => shuffledForMember(places, 'meetup-1', `user-${i}`).join()),
    )
    expect(orders.size).toBeGreaterThan(15)
  })

  it('spreads the first spot across places instead of favoring the first one added', () => {
    const firsts = new Map<string, number>()
    const members = 4000
    for (let i = 0; i < members; i++) {
      const first = shuffledForMember(places, 'meetup-1', `user-${i}`)[0]!
      firsts.set(first, (firsts.get(first) ?? 0) + 1)
    }
    expect(firsts.size).toBe(places.length)
    const even = members / places.length
    for (const count of firsts.values()) {
      expect(count).toBeGreaterThan(even * 0.8)
      expect(count).toBeLessThan(even * 1.2)
    }
  })

  it('handles empty and single-place shortlists', () => {
    expect(shuffledForMember([], 'm', 'u')).toEqual([])
    expect(shuffledForMember(['only'], 'm', 'u')).toEqual(['only'])
  })

  it('starts a new ballot in the member order, flagged as not yet complete', () => {
    const start = startingRanking(places, [], 'meetup-1', 'user-1')
    expect(start.ranking).toEqual(shuffledForMember(places, 'meetup-1', 'user-1'))
    expect(start.complete).toBe(false)
  })

  it('keeps a cast ballot in the order it was cast', () => {
    const cast = ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a']
    expect(startingRanking(places, cast, 'meetup-1', 'user-1')).toEqual({ ranking: cast, complete: true })
  })

  it('puts places a cast ballot left out after it, and drops places no longer on the shortlist', () => {
    const start = startingRanking(places, ['c', 'gone', 'a', 'c'], 'meetup-1', 'user-1')
    expect(start.ranking.slice(0, 2)).toEqual(['c', 'a'])
    expect([...start.ranking.slice(2)].sort()).toEqual(['b', 'd', 'e', 'f', 'g', 'h'])
    expect(start.ranking).toHaveLength(places.length)
    expect(start.complete).toBe(false)
  })
})
