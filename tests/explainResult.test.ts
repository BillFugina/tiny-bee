import { describe, expect, it } from 'vitest'
import { instantRunoff, type Ballot } from '../domain/vote/instant-runoff.js'
import { explainRound, whyItWon, type ExplainedRound } from '../src/pages/meetup/explainResult.js'

/** Counts the ballots and names the rounds the way the results page gets them. */
function count(candidates: string[], ballots: Ballot[]): ExplainedRound[] {
  return instantRunoff(candidates, ballots).rounds.map((round) => ({
    number: round.number,
    active: round.active,
    tallies: Object.entries(round.tallies).map(([label, votes]) => ({ label, votes })),
    eliminated: round.eliminated,
    winner: round.winner,
    reason: round.reason.kind,
    tieBrokenByRound: round.reason.kind === 'tie-broken-by-earlier-round' ? round.reason.round : null,
    tied: 'tied' in round.reason ? round.reason.tied : [],
  }))
}

describe('whyItWon', () => {
  it('names both tie-breaks when ties decided the winner, as in the sample meetup', () => {
    // The sample's ballots: Clover 2, Bramble 1, Twin Oaks 1, then Clover and Bramble 2-2.
    const rounds = count(
      ['Clover', 'Bramble', 'Twin Oaks'],
      [
        ['Clover', 'Twin Oaks', 'Bramble'],
        ['Bramble', 'Clover', 'Twin Oaks'],
        ['Twin Oaks', 'Bramble', 'Clover'],
        ['Clover', 'Bramble', 'Twin Oaks'],
      ],
    )
    const why = whyItWon(rounds)
    expect(why).toEqual([
      'Clover and Bramble tied 2–2 in round 2. Clover had more votes in round 1 (2 to 1), so it wins the tie.',
      'Round 1 also had a tie for fewest votes between Bramble and Twin Oaks. There was no earlier round to break it, so Twin Oaks went out because it was added to the shortlist last.',
    ])
    expect(why.join(' ')).not.toContain('only place')
  })

  it('says when the last two were level in every round and shortlist order decided it', () => {
    const rounds = count(['A', 'B'], [['A'], ['B']])
    expect(whyItWon(rounds)).toEqual([
      'A and B tied 1–1 in round 1, and every earlier round too. B was added to the shortlist after A, so it went out and A wins the tie.',
    ])
  })

  it('gives the majority and its numbers when there was no tie', () => {
    const rounds = count(['A', 'B', 'C'], [['A'], ['A'], ['B'], ['B'], ['C', 'A']])
    expect(whyItWon(rounds)).toEqual(['A got more than half the votes in round 2 (3 of 5), so it wins.'])
  })

  it('still names an earlier tie-break when a majority won in the end', () => {
    const rounds = count(['A', 'B', 'C'], [['A'], ['A'], ['B', 'A'], ['C', 'A']])
    expect(whyItWon(rounds)).toEqual([
      'A got more than half the votes in round 2 (3 of 4), so it wins.',
      'Round 1 had a tie for fewest votes between B and C. There was no earlier round to break it, so C went out because it was added to the shortlist last.',
    ])
  })

  it('says a lone place won because it was the only one on the ballot', () => {
    expect(whyItWon(count(['A'], [['A']]))).toEqual(['A was the only place on the ballot, so it wins.'])
  })

  it('has nothing to say when nobody voted', () => {
    expect(whyItWon([])).toEqual([])
  })
})

describe('explainRound', () => {
  it('names the tied places and the counts that broke the tie', () => {
    const rounds = count(
      ['Clover', 'Bramble', 'Twin Oaks'],
      [
        ['Clover', 'Twin Oaks', 'Bramble'],
        ['Bramble', 'Clover', 'Twin Oaks'],
        ['Twin Oaks', 'Bramble', 'Clover'],
        ['Clover', 'Bramble', 'Twin Oaks'],
      ],
    )
    expect(rounds.map((round) => explainRound(round, rounds))).toEqual([
      "Bramble and Twin Oaks tied for fewest votes, with 1 vote each. Twin Oaks was added to the shortlist last, so it's out.",
      "Clover and Bramble tied for fewest votes, with 2 votes each. Bramble had fewer in round 1 (Clover 2, Bramble 1), so it's out.",
      'Clover is the only place left, so it wins.',
    ])
  })

  it('leaves out one round of counts when three places tied', () => {
    const round: ExplainedRound = {
      number: 3,
      active: 3,
      tallies: [
        { label: 'A', votes: 1 },
        { label: 'B', votes: 1 },
        { label: 'C', votes: 1 },
      ],
      eliminated: 'A',
      winner: null,
      reason: 'tie-broken-by-earlier-round',
      tieBrokenByRound: 1,
      tied: ['A', 'B', 'C'],
    }
    expect(explainRound(round, [])).toBe(
      "A, B and C tied for fewest votes, with 1 vote each. A had fewer in round 1, so it's out.",
    )
  })

  it('still reads when an older stored result has no tied list', () => {
    const round: ExplainedRound = {
      number: 1,
      active: 2,
      tallies: [
        { label: 'A', votes: 1 },
        { label: 'B', votes: 1 },
      ],
      eliminated: 'B',
      winner: null,
      reason: 'tie-broken-by-list-order',
      tieBrokenByRound: null,
      tied: [],
    }
    expect(explainRound(round, [round])).toBe(
      "A tie for fewest votes, with 1 vote each. B was added to the shortlist last, so it's out.",
    )
  })
})

describe('shortlist-order tie-breaks after earlier rounds narrowed the tie', () => {
  // Shortlist order A, B, C, D. Round 1: A 2, B 2, C 3, D 2; D goes out by
  // shortlist order. Round 2: A 3, B 3, C 3. Round 1 rules C out of the tie,
  // then shortlist order sends B out of A and B, though C was added after B.
  const rounds = count(['A', 'B', 'C', 'D'], [['A'], ['A'], ['B'], ['B'], ['C'], ['C'], ['C'], ['D', 'A'], ['D', 'B']])

  it('does not claim every tied place was level before, or that the loser was added last of all', () => {
    expect(rounds[1]).toMatchObject({ eliminated: 'B', reason: 'tie-broken-by-list-order', tied: ['A', 'B', 'C'] })
    expect(explainRound(rounds[1]!, rounds)).toBe(
      "A, B and C tied for fewest votes, with 3 votes each. Earlier rounds didn't settle it, and of the places still level, B was added to the shortlist last, so it's out.",
    )
    expect(whyItWon(rounds).join(' ')).toContain(
      "Round 2 also had a tie for fewest votes between A, B and C. Earlier rounds didn't settle it, so B went out because, of the places still level, it was added to the shortlist last.",
    )
  })
})
