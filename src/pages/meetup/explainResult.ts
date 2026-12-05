/**
 * Plain-words explanations of a ranked-choice count, for the results page.
 *
 * The count itself lives in domain/vote/instant-runoff.ts. This only turns
 * its rounds into sentences, so a member can see exactly how the winner was
 * chosen, including any tie that had to be broken and what broke it.
 */

export type RoundReasonKind =
  'majority' | 'last-standing' | 'fewest-votes' | 'tie-broken-by-earlier-round' | 'tie-broken-by-list-order'

/** One round as the results page receives it: places named, not ids. */
export type ExplainedRound = {
  number: number
  active: number
  tallies: readonly { label: string; votes: number }[]
  eliminated: string | null
  winner: string | null
  reason: RoundReasonKind
  tieBrokenByRound: number | null
  /** The places that tied for fewest votes, when a tie was broken this round. */
  tied: readonly string[]
}

export function isTieBreak(round: ExplainedRound): boolean {
  return round.reason === 'tie-broken-by-earlier-round' || round.reason === 'tie-broken-by-list-order'
}

/**
 * Why the winner won, as one or more sentences for the hero card. The first
 * says what decided it; any others name ties broken in earlier rounds.
 */
export function whyItWon(rounds: readonly ExplainedRound[]): string[] {
  const final = rounds.at(-1)
  if (!final) return []
  const winner = final.winner ?? 'The winner'

  let lead: string
  let explained: ExplainedRound | undefined
  if (final.reason === 'majority') {
    const votes = votesIn(final, winner)
    lead = `${winner} got more than half the votes in round ${final.number} (${votes} of ${final.active}), so it wins.`
  } else if (rounds.length === 1) {
    lead = `${winner} was the only place on the ballot, so it wins.`
  } else {
    // One place goes out per round, so the round before had exactly two left.
    // Two places without a majority means they tied, so a tie-break decided it.
    explained = rounds[rounds.length - 2]!
    lead = finalPair(explained, winner, rounds)
  }

  const others = rounds
    .filter((round) => round !== explained && isTieBreak(round))
    .map((round) => earlierTie(round, rounds, Boolean(explained)))
  return [lead, ...others]
}

/** What happened in one round, for the round-by-round detail. */
export function explainRound(round: ExplainedRound, rounds: readonly ExplainedRound[]): string {
  const out = round.eliminated ?? 'A place'
  switch (round.reason) {
    case 'majority':
      return `${round.winner} has more than half the votes, so it wins.`
    case 'last-standing':
      return `${round.winner} is the only place left, so it wins.`
    case 'fewest-votes':
      return `${out} has the fewest votes, so it's out. Its ballots move to their next choice.`
    case 'tie-broken-by-earlier-round': {
      const back = tieRound(round, rounds)
      return `${tiedFor(round)} ${out} had fewer in round ${round.tieBrokenByRound}${countsFor(back, round.tied, out)}, so it's out.`
    }
    case 'tie-broken-by-list-order':
      if (round.number === 1) return `${tiedFor(round)} ${out} was added to the shortlist last, so it's out.`
      if (round.tied.length === 2) {
        return `${tiedFor(round)} They were level in every earlier round too. ${out} was added to the shortlist last, so it's out.`
      }
      return `${tiedFor(round)} Earlier rounds didn't settle it, and of the places still level, ${out} was added to the shortlist last, so it's out.`
  }
}

function finalPair(round: ExplainedRound, winner: string, rounds: readonly ExplainedRound[]): string {
  const loser = round.eliminated ?? 'the other place'
  const score = `${votesIn(round, winner)}–${votesIn(round, loser)}`
  switch (round.reason) {
    case 'tie-broken-by-earlier-round': {
      const back = tieRound(round, rounds)
      const detail = back ? ` (${votesIn(back, winner)} to ${votesIn(back, loser)})` : ''
      return `${winner} and ${loser} tied ${score} in round ${round.number}. ${winner} had more votes in round ${round.tieBrokenByRound}${detail}, so it wins the tie.`
    }
    case 'tie-broken-by-list-order':
      return `${winner} and ${loser} tied ${score} in round ${round.number}, and every earlier round too. ${loser} was added to the shortlist after ${winner}, so it went out and ${winner} wins the tie.`
    default:
      return `${loser} had fewer votes in round ${round.number}, so it went out and ${winner} wins.`
  }
}

function earlierTie(round: ExplainedRound, rounds: readonly ExplainedRound[], also: boolean): string {
  const out = round.eliminated ?? 'A place'
  const tied = `Round ${round.number} ${also ? 'also ' : ''}had a tie for fewest votes between ${list(round.tied)}.`
  if (round.reason === 'tie-broken-by-earlier-round') {
    const back = tieRound(round, rounds)
    return `${tied} ${out} went out because it had fewer votes in round ${round.tieBrokenByRound}${countsFor(back, round.tied, out)}.`
  }
  if (round.number === 1) {
    return `${tied} There was no earlier round to break it, so ${out} went out because it was added to the shortlist last.`
  }
  if (round.tied.length === 2) {
    return `${tied} They were level in every earlier round, so ${out} went out because it was added to the shortlist last.`
  }
  // With three or more tied, earlier rounds may have ruled some out first, so
  // shortlist order only decided among the places still level.
  return `${tied} Earlier rounds didn't settle it, so ${out} went out because, of the places still level, it was added to the shortlist last.`
}

function tiedFor(round: ExplainedRound): string {
  const votes = round.eliminated === null ? 0 : votesIn(round, round.eliminated)
  const each = votes === 1 ? '1 vote each' : `${votes} votes each`
  return round.tied.length > 1
    ? `${list(round.tied)} tied for fewest votes, with ${each}.`
    : `A tie for fewest votes, with ${each}.`
}

function tieRound(round: ExplainedRound, rounds: readonly ExplainedRound[]): ExplainedRound | undefined {
  return round.tieBrokenByRound === null ? undefined : rounds.find((r) => r.number === round.tieBrokenByRound)
}

function votesIn(round: ExplainedRound, label: string): number {
  return round.tallies.find((t) => t.label === label)?.votes ?? 0
}

/**
 * The two tied places' votes in the round that broke their tie, the place that
 * went out first: " (1 to 2)". With three or more tied, earlier rounds may have
 * narrowed them in steps, so one round's counts could mislead; then no counts
 * are shown.
 */
function countsFor(round: ExplainedRound | undefined, labels: readonly string[], out: string): string {
  const other = labels.find((label) => label !== out)
  if (!round || labels.length !== 2 || other === undefined) return ''
  return ` (${votesIn(round, out)} to ${votesIn(round, other)})`
}

function list(labels: readonly string[]): string {
  if (labels.length <= 1) return labels[0] ?? ''
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
}
