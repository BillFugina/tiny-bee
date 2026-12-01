import type { Db } from '../db/client.js'
import type { ReachArea, ReachProvider } from '../maps/reach.js'
import { hasStart, listMembers, requireMember } from './members.js'

/**
 * What the meetup maps show of the group: a pin on each member's starting
 * town and, with a reach provider, the area they can drive to within their
 * limit. Both come from the town, never from an exact address, so the map
 * shows nothing the group can't already see (everyone's town and limit are
 * on the drive times). Areas are drawn fresh each time and not stored.
 */
export async function meetupMapPeople(
  db: Db,
  input: { meetupId: string },
  userId: string,
  reach: ReachProvider | null | undefined,
) {
  await requireMember(db, input.meetupId, userId)
  const ready = (await listMembers(db, input.meetupId)).filter(hasStart)

  // Members in the same town with the same limit share one area.
  const shown = (minutes: number) => (reach ? Math.min(minutes, reach.maxMinutes) : minutes)
  const keyOf = (m: (typeof ready)[number]) => `${m.startLat},${m.startLng},${shown(m.maxMinutes)}`
  const areas = new Map<string, Promise<ReachArea | null>>()
  let failed = false
  if (reach) {
    for (const m of ready) {
      const key = keyOf(m)
      if (areas.has(key)) continue
      areas.set(
        key,
        reach.area({ lat: m.startLat, lng: m.startLng }, shown(m.maxMinutes)).catch((error: unknown) => {
          console.error('[maps] a reach area failed:', error)
          failed = true
          return null
        }),
      )
    }
  }

  const people = await Promise.all(
    ready.map(async (m) => ({
      name: m.name,
      isMe: m.userId === userId,
      town: m.startLabel ?? '',
      lat: m.startLat,
      lng: m.startLng,
      maxMinutes: m.maxMinutes,
      /** The limit the area is drawn at: the provider's cap when the member's limit is longer. */
      shownMinutes: shown(m.maxMinutes),
      area: reach ? await areas.get(keyOf(m))! : null,
    })),
  )
  return {
    /** Who drew the areas and the longest drive they can show, or null when areas are off. */
    reach: reach ? { source: reach.source, maxMinutes: reach.maxMinutes } : null,
    /** Some areas couldn't be drawn just now. */
    failed,
    people,
  }
}
