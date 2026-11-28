import { and, eq, sql } from 'drizzle-orm'
import { groupNeeds, type GroupNeeds } from '../../domain/index.js'
import type { NeedStrength, VenueNeed } from '../../shared/schemas.js'
import type { Db } from '../db/client.js'
import { memberVenueNeed } from '../db/schema.js'
import { requireMember } from './members.js'

export type MyNeed = { need: VenueNeed; strength: NeedStrength }

/** The caller's own venue needs. There is no way to ask for anyone else's. */
export async function myVenueNeeds(db: Db, meetupId: string, userId: string): Promise<MyNeed[]> {
  await requireMember(db, meetupId, userId)
  return readNeeds(db, meetupId, userId)
}

function readNeeds(db: Db, meetupId: string, userId: string) {
  return db
    .select({ need: memberVenueNeed.need, strength: memberVenueNeed.strength })
    .from(memberVenueNeed)
    .where(and(eq(memberVenueNeed.meetupId, meetupId), eq(memberVenueNeed.userId, userId)))
    .orderBy(memberVenueNeed.need)
}

/** Replaces the caller's venue needs with this list (an empty list clears them). */
export async function setMyVenueNeeds(db: Db, input: { meetupId: string; needs: MyNeed[] }, userId: string) {
  await requireMember(db, input.meetupId, userId)
  const mine = and(eq(memberVenueNeed.meetupId, input.meetupId), eq(memberVenueNeed.userId, userId))
  // neon-http has no interactive transactions, so a batch-free replace: drop the
  // ones no longer listed, then upsert the rest. Each step leaves a valid list.
  const keep = new Set(input.needs.map((n) => n.need))
  const before = await readNeeds(db, input.meetupId, userId)
  const gone = before.filter((n) => !keep.has(n.need)).map((n) => n.need)
  for (const need of gone) await db.delete(memberVenueNeed).where(and(mine, eq(memberVenueNeed.need, need)))
  if (input.needs.length) {
    await db
      .insert(memberVenueNeed)
      .values(input.needs.map((n) => ({ meetupId: input.meetupId, userId, ...n })))
      .onConflictDoUpdate({
        target: [memberVenueNeed.meetupId, memberVenueNeed.userId, memberVenueNeed.need],
        set: { strength: sql`excluded.strength` },
      })
  }
  return { needs: await readNeeds(db, input.meetupId, userId) }
}

/**
 * Everyone's needs folded together, with no link back to who said what. Only
 * ever used to filter and order venues; never returned as a list.
 */
export async function loadGroupNeeds(db: Db, meetupId: string): Promise<GroupNeeds> {
  const rows = await db
    .select({ need: memberVenueNeed.need, strength: memberVenueNeed.strength })
    .from(memberVenueNeed)
    .where(eq(memberVenueNeed.meetupId, meetupId))
  return groupNeeds(rows)
}
