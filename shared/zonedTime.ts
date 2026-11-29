/**
 * Wall-clock dates and times in a named time zone, for the "When you meet"
 * form. The meetup's time is set in its own zone, so an organizer editing it
 * from somewhere else still sees and saves the meetup's local time.
 */

/** The date ("2026-12-05") and time ("19:00") an instant shows on a clock in this zone. */
export function wallClock(instant: Date, timeZone: string): { date: string; time: string } {
  const p = parts(instant.getTime(), timeZone)
  const pad = (n: number) => String(n).padStart(2, '0')
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` }
}

/**
 * The instant a clock in this zone shows this date ("2026-12-05") and time
 * ("19:00"), or null for input that isn't a date and time. A time skipped by a
 * daylight-saving change lands just after the change.
 */
export function fromWallClock(date: string, time: string, timeZone: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  const t = /^(\d{2}):(\d{2})$/.exec(time)
  if (!d || !t) return null
  const wall = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]))
  if (Number.isNaN(wall)) return null
  // Guess with the zone's offset at the wall time, then correct once in case
  // that guess fell on the other side of a daylight-saving change.
  const guess = wall - offsetMs(wall, timeZone)
  const corrected = wall - offsetMs(guess, timeZone)
  if (corrected === guess) return new Date(guess)
  // The correction is right unless the wall time doesn't exist (the clocks
  // jumped past it); then neither instant shows it, and the first guess is the
  // one just after the jump.
  const shown = wallClock(new Date(corrected), timeZone)
  return new Date(shown.date === date && shown.time === time ? corrected : guess)
}

/** How far this zone's clock is ahead of UTC at an instant, in milliseconds. */
function offsetMs(instant: number, timeZone: string): number {
  const p = parts(instant, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(instant / 1000) * 1000
}

function parts(instant: number, timeZone: string) {
  const values: Record<string, number> = {}
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  })
  for (const part of format.formatToParts(new Date(instant))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value)
  }
  return {
    year: values.year ?? 1970,
    month: values.month ?? 1,
    day: values.day ?? 1,
    hour: values.hour ?? 0,
    minute: values.minute ?? 0,
    second: values.second ?? 0,
  }
}
