import { and, eq } from 'drizzle-orm'
import { groupNeeds, type GroupNeeds } from '../../domain/index.js'
import { venueNeedsField, type NeedStrength, type VenueNeed } from '../../shared/schemas.js'
import type { Db } from '../db/client.js'
import { meetupMember } from '../db/schema.js'
import { requireMember } from './members.js'

export type MyNeed = { need: VenueNeed; strength: NeedStrength }

/** A stored list read defensively: anything malformed counts as no needs. */
function clean(value: unknown): MyNeed[] {
  const parsed = venueNeedsField.safeParse(value)
  return parsed.success ? [...parsed.data].sort((a, b) => a.need.localeCompare(b.need)) : []
}

/** The caller's own venue needs. There is no way to ask for anyone else's. */
export async function myVenueNeeds(db: Db, meetupId: string, userId: string): Promise<MyNeed[]> {
  await requireMember(db, meetupId, userId)
  const [row] = await db
    .select({ needs: meetupMember.venueNeeds })
    .from(meetupMember)
    .where(and(eq(meetupMember.meetupId, meetupId), eq(meetupMember.userId, userId)))
  return clean(row?.needs)
}

/** Replaces the caller's venue needs with this list (an empty list clears them), in one write. */
export async function setMyVenueNeeds(db: Db, input: { meetupId: string; needs: MyNeed[] }, userId: string) {
  await requireMember(db, input.meetupId, userId)
  const needs = clean(input.needs)
  await db
    .update(meetupMember)
    .set({ venueNeeds: needs })
    .where(and(eq(meetupMember.meetupId, input.meetupId), eq(meetupMember.userId, userId)))
  return { needs }
}

/**
 * Everyone's needs folded together, with no link back to who said what. Only
 * ever used to filter and order venues; never returned as a list.
 */
export async function loadGroupNeeds(db: Db, meetupId: string): Promise<GroupNeeds> {
  const rows = await db
    .select({ needs: meetupMember.venueNeeds })
    .from(meetupMember)
    .where(eq(meetupMember.meetupId, meetupId))
  return groupNeeds(rows.flatMap((r) => clean(r.needs)))
}
