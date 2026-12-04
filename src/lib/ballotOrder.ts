// A ballot that starts in shortlist order nudges anyone who casts it as is
// toward whatever was added first. So each member gets the places in their own
// shuffled order. The shuffle is seeded by the meetup and the member, so it
// stays the same across reloads and devices, and differs from one member to
// the next.

/** A 32-bit hash of a string (FNV-1a), used to seed the shuffle. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** A small seeded random number generator (mulberry32), returning [0, 1). */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The ids in a shuffled order that is fixed for this meetup and member. */
export function shuffledForMember<T>(ids: readonly T[], meetupId: string, userId: string): T[] {
  const next = [...ids]
  const rand = random(hash(`${meetupId}:${userId}`))
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[next[i], next[j]] = [next[j]!, next[i]!]
  }
  return next
}

/**
 * Where the ballot starts: what this member already cast comes first, in its
 * order, and every place it left out follows in the member's shuffled order.
 * `complete` says whether the cast ballot already ranked every place.
 */
export function startingRanking(
  candidateIds: readonly string[],
  cast: readonly string[],
  meetupId: string,
  userId: string,
): { ranking: string[]; complete: boolean } {
  const valid = new Set(candidateIds)
  const kept = [...new Set(cast.filter((id) => valid.has(id)))]
  const keptSet = new Set(kept)
  const rest = shuffledForMember(
    candidateIds.filter((id) => !keptSet.has(id)),
    meetupId,
    userId,
  )
  return { ranking: [...kept, ...rest], complete: rest.length === 0 }
}
