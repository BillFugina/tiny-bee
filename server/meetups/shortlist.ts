import { TRPCError } from '@trpc/server'
import { and, asc, eq, sql, type SQL } from 'drizzle-orm'
import { fit } from '../../domain/index.js'
import { SHORTLIST_MAX } from '../../shared/schemas.js'
import type { Db } from '../db/client.js'
import { meetup, shortlistItem, user } from '../db/schema.js'
import { townLabel, type TownDirectory } from '../places/directory.js'
import { getMeetupState, requireMember } from './members.js'
import { loadGroupNeeds, myVenueNeeds } from './needs.js'
import { rows } from './sql.js'

/** Shortlist items in the order they were added, which is also the vote's candidate order. */
export function listItems(db: Db, meetupId: string) {
  return db
    .select({
      id: shortlistItem.id,
      kind: shortlistItem.kind,
      townId: shortlistItem.townId,
      label: shortlistItem.label,
      lat: shortlistItem.lat,
      lng: shortlistItem.lng,
      note: shortlistItem.note,
      venueName: shortlistItem.venueName,
      venueTown: shortlistItem.venueTown,
      venueAddress: shortlistItem.venueAddress,
      venueCategory: shortlistItem.venueCategory,
      venueFacts: shortlistItem.venueFacts,
      venuePlaceId: shortlistItem.venuePlaceId,
      addedBy: shortlistItem.addedBy,
      addedByName: user.name,
    })
    .from(shortlistItem)
    .leftJoin(user, eq(user.id, shortlistItem.addedBy))
    .where(eq(shortlistItem.meetupId, meetupId))
    .orderBy(asc(shortlistItem.createdAt), asc(shortlistItem.id))
}

export async function viewShortlist(db: Db, meetupId: string, userId: string) {
  const { role } = await requireMember(db, meetupId, userId)
  const { phase } = await getMeetupState(db, meetupId)
  const [items, group, mine] = await Promise.all([
    listItems(db, meetupId),
    loadGroupNeeds(db, meetupId),
    myVenueNeeds(db, meetupId, userId),
  ])
  const myMust = mine.filter((n) => n.strength === 'must').map((n) => n.need)
  return {
    phase,
    max: SHORTLIST_MAX,
    /** Towns or venues; null while the shortlist is empty. */
    kind: items[0]?.kind ?? null,
    items: items.map((item) => ({
      id: item.id,
      kind: item.kind,
      townId: item.townId,
      label: item.label,
      note: item.note,
      addedBy: item.addedByName ?? 'Someone who left',
      canRemove: phase === 'planning' && (role === 'organizer' || item.addedBy === userId),
      venue:
        item.kind === 'venue'
          ? {
              name: item.venueName ?? item.label,
              town: item.venueTown ?? '',
              address: item.venueAddress,
              category: item.venueCategory,
              lat: item.lat,
              lng: item.lng,
              // Whether the map confirms every must-have in the group. Says nothing about whose.
              suitsEveryone: fit(item.venueFacts ?? {}, group.must) === 'yes',
              /** Against the caller's own must-haves only. */
              fitsMe: fit(item.venueFacts ?? {}, myMust),
            }
          : null,
    })),
  }
}

export async function addItem(
  db: Db,
  towns: TownDirectory,
  input: { meetupId: string; townId: number; note?: string | undefined },
  userId: string,
) {
  await requireMember(db, input.meetupId, userId)
  await requirePlanning(db, input.meetupId)
  const town = towns.get(input.townId)
  if (!town) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a town from the list.' })

  let added: { id: string; label: string } | undefined
  try {
    added = await insertWithSlot(
      db,
      input.meetupId,
      'town',
      sql`insert into ${shortlistItem} (meetup_id, town_id, label, lat, lng, note, added_by)
        select id, ${town.id}, ${townLabel(town)}, ${town.lat}, ${town.lng}, ${input.note || null}, ${userId}
        from slot
        returning id, label`,
    )
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new TRPCError({ code: 'CONFLICT', message: `${townLabel(town)} is already on the shortlist.` })
    }
    throw err
  }
  if (!added) await explainNoSlot(db, input.meetupId, 'town')
  return added!
}

/**
 * One statement: take a slot on the meetup row, then insert. The update locks
 * the row and rechecks phase, count and kind against its latest version, so
 * concurrent adds, removals and opening voting run one after another, and a
 * town and a venue can't both be first onto an empty shortlist. A failed insert
 * (a duplicate) undoes the slot too. `insert` selects from the `slot` CTE.
 * Returns undefined when there was no slot.
 */
export async function insertWithSlot(
  db: Db,
  meetupId: string,
  kind: 'town' | 'venue',
  insert: SQL,
): Promise<{ id: string; label: string } | undefined> {
  const [added] = await rows<{ id: string; label: string }>(
    db.execute(sql`
      with slot as (
        update ${meetup} set shortlist_count = shortlist_count + 1, shortlist_kind = ${kind}
        where id = ${meetupId} and phase = 'planning' and shortlist_count < ${SHORTLIST_MAX}
          and (shortlist_kind is null or shortlist_kind = ${kind})
        returning id
      )
      ${insert}
    `),
  )
  return added
}

/** Says why an add found no slot: voting started, the list is full, or it holds the other kind. */
export async function explainNoSlot(db: Db, meetupId: string, kind: 'town' | 'venue'): Promise<never> {
  await requirePlanning(db, meetupId)
  const [row] = await db
    .select({ kind: meetup.shortlistKind, count: meetup.shortlistCount })
    .from(meetup)
    .where(eq(meetup.id, meetupId))
  if (row && row.count < SHORTLIST_MAX && row.kind && row.kind !== kind) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        row.kind === 'town'
          ? 'This shortlist holds towns, so the group votes on a town. Remove the towns to vote on venues instead.'
          : 'This shortlist holds venues, so the group votes on a venue. Remove the venues to vote on towns instead.',
    })
  }
  throw full()
}

export async function removeItem(db: Db, input: { meetupId: string; itemId: string }, userId: string) {
  const { role } = await requireMember(db, input.meetupId, userId)
  await requirePlanning(db, input.meetupId)
  const mine = and(eq(shortlistItem.id, input.itemId), eq(shortlistItem.meetupId, input.meetupId))
  const [item] = await db.select({ addedBy: shortlistItem.addedBy }).from(shortlistItem).where(mine)
  if (!item) throw new TRPCError({ code: 'NOT_FOUND', message: 'That place is not on the shortlist.' })
  if (role !== 'organizer' && item.addedBy !== userId) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Only whoever added it, or the organizer, can remove it.' })
  }
  // Lock the meetup row while it is in planning, delete, and give the slot back
  // (clearing the kind once the list is empty), all in one statement. A removal that lost a race deletes nothing and
  // returns nothing, so the count stays right.
  const removed = await rows(
    db.execute(sql`
      with planning as (
        select id from ${meetup} where id = ${input.meetupId} and phase = 'planning' for update
      ),
      gone as (
        delete from ${shortlistItem} using planning
        where ${shortlistItem.id} = ${input.itemId} and ${shortlistItem.meetupId} = planning.id
        returning ${shortlistItem.meetupId} as meetup_id
      )
      update ${meetup} set shortlist_count = shortlist_count - 1,
        shortlist_kind = case when shortlist_count - 1 = 0 then null else shortlist_kind end
      from gone where ${meetup.id} = gone.meetup_id
      returning ${meetup.id}
    `),
  )
  if (removed.length === 0) await requirePlanning(db, input.meetupId)
  return { removed: true }
}

/** Postgres unique violation, from node-postgres or Neon, possibly wrapped by Drizzle. */
export function isUniqueViolation(err: unknown): boolean {
  for (let e = err as { code?: unknown; cause?: unknown } | undefined, i = 0; e && i < 3; i++) {
    if (e.code === '23505') return true
    e = e.cause as typeof e
  }
  return false
}

function full() {
  return new TRPCError({ code: 'BAD_REQUEST', message: `The shortlist holds ${SHORTLIST_MAX} places at most.` })
}

export async function requirePlanning(db: Db, meetupId: string) {
  const { phase } = await getMeetupState(db, meetupId)
  if (phase !== 'planning') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Voting has started, so the shortlist is fixed.' })
  }
}
