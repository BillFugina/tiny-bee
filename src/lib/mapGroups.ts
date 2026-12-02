/**
 * Grouping map pins that sit too close together to tell apart. Kept apart
 * from the map component so it can be tested without Google's script.
 */

/** Venue pins whose centers are closer than this, in screen pixels, share one pin. */
export const GROUP_PX = 26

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
  const groups: { at: { x: number; y: number }; pins: P[] }[] = []
  const alone: P[][] = []
  for (const pin of pins) {
    if (pin.kind !== 'venue' && pin.kind !== 'listed') {
      alone.push([pin])
      continue
    }
    const at = toPixels(pin.lat, pin.lng, zoom)
    const near = groups.find((g) => Math.hypot(g.at.x - at.x, g.at.y - at.y) < GROUP_PX)
    if (near) near.pins.push(pin)
    else groups.push({ at, pins: [pin] })
  }
  return [...alone, ...groups.map((g) => g.pins)]
}
