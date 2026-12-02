import { distanceKm, type LatLng } from '../fairness/geo.js'

const KM_PER_DEGREE_LAT = 111.32

/**
 * Where to search around an area so results cover the whole town, not just
 * the streets nearest its center: the center itself, then a point offsetKm
 * north, east, south and west of it.
 */
export function searchSpots(center: LatLng, offsetKm: number): LatLng[] {
  const dLat = offsetKm / KM_PER_DEGREE_LAT
  const cos = Math.max(Math.cos((center.lat * Math.PI) / 180), 0.01)
  const dLng = offsetKm / (KM_PER_DEGREE_LAT * cos)
  return [
    center,
    { lat: center.lat + dLat, lng: center.lng },
    { lat: center.lat, lng: center.lng + dLng },
    { lat: center.lat - dLat, lng: center.lng },
    { lat: center.lat, lng: center.lng - dLng },
  ]
}

/**
 * Takes up to count items in rank order, skipping any closer than gapKm to
 * one already taken (or to a point in `taken`), so picks don't bunch on one
 * block. If that leaves fewer than count, the best skipped ones fill in, so a
 * small or dense town still gets its full share.
 */
export function spacedPicks<T extends LatLng>(
  ranked: readonly T[],
  count: number,
  gapKm: number,
  taken: readonly LatLng[] = [],
): T[] {
  if (count <= 0) return []
  const near = [...taken]
  const picked: T[] = []
  for (const item of ranked) {
    if (picked.length >= count) break
    if (near.some((p) => distanceKm(p, item) < gapKm)) continue
    picked.push(item)
    near.push(item)
  }
  if (picked.length < count) {
    // Too few far enough apart: the best of the skipped ones fill in.
    const chosen = new Set<T>(picked)
    for (const item of ranked) {
      if (picked.length >= count) break
      if (!chosen.has(item)) {
        picked.push(item)
        chosen.add(item)
      }
    }
    // Keep rank order across both passes.
    const order = new Map(ranked.map((item, i) => [item, i]))
    picked.sort((a, b) => order.get(a)! - order.get(b)!)
  }
  return picked
}
