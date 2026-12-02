/**
 * Grouping map pins that sit too close together to tell apart. Kept apart
 * from the map component so it can be tested without Google's script.
 */

/** Pins closer than this, in screen pixels, overlap: a group pin is about 14 px across its radius, a venue pin 11, plus their outlines. */
export const GROUP_PX = 30

type Groupable = { lat: number; lng: number; kind: string }

/** Where a point sits on Google's world map at a zoom, in screen pixels. */
export function toPixels(lat: number, lng: number, zoom: number) {
  const size = 256 * 2 ** zoom
  const sin = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999)
  return {
    x: ((lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  }
}

/**
 * Venue and shortlist pins too close to tell apart at this zoom, grouped so
 * each group can show as one pin with a count. People, towns and the winner
 * always show on their own.
 */
export function groupPins<P extends Groupable>(pins: P[], zoom: number): P[][] {
  type Group = { x: number; y: number; pins: P[] }
  const alone: P[][] = []
  const groups: Group[] = []
  for (const pin of pins) {
    if (pin.kind !== 'venue' && pin.kind !== 'listed') alone.push([pin])
    else groups.push({ ...toPixels(pin.lat, pin.lng, zoom), pins: [pin] })
  }
  // Merge the two closest groups until every group's center, where its pin is
  // drawn, sits at least GROUP_PX from every other, so no two pins overlap.
  for (;;) {
    let best: [number, number] | null = null
    let bestGap = GROUP_PX
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const gap = Math.hypot(groups[i]!.x - groups[j]!.x, groups[i]!.y - groups[j]!.y)
        if (gap < bestGap) {
          bestGap = gap
          best = [i, j]
        }
      }
    }
    if (!best) break
    const [a, b] = [groups[best[0]]!, groups[best[1]]!]
    const n = a.pins.length + b.pins.length
    groups[best[0]] = {
      x: (a.x * a.pins.length + b.x * b.pins.length) / n,
      y: (a.y * a.pins.length + b.y * b.pins.length) / n,
      pins: [...a.pins, ...b.pins],
    }
    groups.splice(best[1], 1)
  }
  return [...alone, ...groups.map((g) => g.pins)]
}

/** The letter a venue goes by on the map and its card: A to Z, then AA, AB and on. */
export function pinLetter(index: number): string {
  let n = index
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}
