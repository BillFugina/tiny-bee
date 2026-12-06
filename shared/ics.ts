/**
 * Calendar files (RFC 5545) and Google Calendar links for a decided meetup.
 * Pure functions with no I/O, so they're easy to test.
 *
 * Times are written in UTC (a trailing Z), which every calendar app reads and
 * shows in the viewer's own zone, so no VTIMEZONE block is needed.
 */

export interface CalendarEvent {
  /** Stays the same for a meetup, so a later file replaces the earlier one. */
  uid: string
  /** Goes up when the time changes; calendars keep the highest one. */
  sequence: number
  start: Date
  end: Date
  summary: string
  location: string | null
  description: string
  url: string | null
  geo: { lat: number; lng: number } | null
  /** When the file was made. */
  stamp: Date
}

const PRODID = '-//tiny-bee//Meetup planner//EN'

/** A .ics file with one event. PUBLISH, so calendars add it without asking anyone to reply. */
export function buildIcs(event: CalendarEvent): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeText(event.uid)}`,
    `SEQUENCE:${Math.max(0, Math.trunc(event.sequence))}`,
    `DTSTAMP:${icsTime(event.stamp)}`,
    `DTSTART:${icsTime(event.start)}`,
    `DTEND:${icsTime(event.end)}`,
    `SUMMARY:${escapeText(event.summary)}`,
    ...(event.location ? [`LOCATION:${escapeText(event.location)}`] : []),
    ...(event.geo ? [`GEO:${event.geo.lat.toFixed(6)};${event.geo.lng.toFixed(6)}`] : []),
    `DESCRIPTION:${escapeText(event.description)}`,
    ...(event.url ? [`URL:${event.url}`] : []),
    'STATUS:CONFIRMED',
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}

/** A link that opens Google Calendar with the event filled in, ready to save. */
export function googleCalendarUrl(event: CalendarEvent): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.summary,
    dates: `${icsTime(event.start)}/${icsTime(event.end)}`,
    details: event.description,
  })
  if (event.location) params.set('location', event.location)
  return `https://calendar.google.com/calendar/render?${params.toString()}`
}

/** Directions to a point from wherever the phone is when it's opened. */
export function directionsUrl(point: { lat: number; lng: number }): string {
  const params = new URLSearchParams({ api: '1', destination: `${point.lat},${point.lng}` })
  return `https://www.google.com/maps/dir/?${params.toString()}`
}

/** 2026-12-05T19:00:00.000Z -> 20261205T190000Z */
export function icsTime(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
}

/** Text values: backslash, semicolon and comma are escaped, and line breaks become \n. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

/**
 * Lines longer than 75 octets are split, each continuation starting with a
 * space. Splits fall between characters, never inside one, so multi-byte
 * letters and emoji stay whole.
 */
export function fold(line: string): string {
  const encoder = new TextEncoder()
  if (encoder.encode(line).length <= 75) return line
  const parts: string[] = []
  let current = ''
  let size = 0
  for (const char of line) {
    const bytes = encoder.encode(char).length
    // The first line holds 75 octets; continuations hold 74 after their leading space.
    const room = parts.length === 0 ? 75 : 74
    if (size + bytes > room) {
      parts.push(current)
      current = ''
      size = 0
    }
    current += char
    size += bytes
  }
  parts.push(current)
  return parts.join('\r\n ')
}
