/**
 * How members' private venue needs shape the venue list. Pure, so it's tested
 * without a database or a network.
 *
 * A venue's facts come from OpenStreetMap through the places service: true
 * when the map says it has something, false when it says it doesn't, and
 * missing when the map doesn't say. Map data is often incomplete, so "missing"
 * is common and is never treated as a yes.
 */

export type VenueFacts = Partial<Record<string, boolean>>

/** yes: every need is confirmed. no: at least one is confirmed missing. unknown: the rest. */
export type Fit = 'yes' | 'unknown' | 'no'

export function fit(facts: VenueFacts, needs: Iterable<string>): Fit {
  let unknown = false
  for (const need of needs) {
    const known = facts[need]
    if (known === false) return 'no'
    if (known !== true) unknown = true
  }
  return unknown ? 'unknown' : 'yes'
}

export type GroupNeeds = {
  /** Every need someone in the group must have, with no hint of who. */
  must: ReadonlySet<string>
  /** How many members would like each nice-to-have. */
  nice: ReadonlyMap<string, number>
}

/** Minutes a confirmed nice-to-have is worth, per member who wants it, when ranking. */
export const NICE_BONUS_MINUTES = 5

export type RankableVenue = { facts: VenueFacts; score: number }

/**
 * Drops venues that confirmedly miss someone's must-have, then ranks the rest:
 * places confirmed to meet every must-have first, then by fairness score
 * (minutes), less a small bonus for each nice-to-have the place confirms.
 * Stable for equal keys, so the caller's order breaks ties.
 */
export function rankVenues<V extends RankableVenue>(venues: readonly V[], needs: GroupNeeds): V[] {
  const keyed = venues
    .map((venue, index) => ({ venue, index, fits: fit(venue.facts, needs.must) }))
    .filter((v) => v.fits !== 'no')
    .map((v) => {
      let bonus = 0
      for (const [need, members] of needs.nice) if (v.venue.facts[need] === true) bonus += members
      return { ...v, key: v.venue.score - bonus * NICE_BONUS_MINUTES }
    })
  keyed.sort((a, b) => rank(a.fits) - rank(b.fits) || a.key - b.key || a.index - b.index)
  return keyed.map((v) => v.venue)
}

function rank(f: Fit) {
  return f === 'yes' ? 0 : 1
}

/** Folds each member's needs into the group's, keeping no link to who said what. */
export function groupNeeds(rows: readonly { need: string; strength: 'must' | 'nice' }[]): GroupNeeds {
  const must = new Set<string>()
  const nice = new Map<string, number>()
  for (const row of rows) {
    if (row.strength === 'must') must.add(row.need)
    else nice.set(row.need, (nice.get(row.need) ?? 0) + 1)
  }
  return { must, nice }
}
