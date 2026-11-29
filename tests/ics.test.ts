import { describe, expect, it, vi } from 'vitest'
import {
  buildIcs,
  directionsUrl,
  escapeText,
  fold,
  googleCalendarUrl,
  icsTime,
  type CalendarEvent,
} from '../server/calendar/ics.js'
import { resendEmail } from '../server/email/email.js'
import { calendarInviteEmail } from '../server/email/messages.js'
import { formatWhen } from '../server/meetups/calendar.js'

const EVENT: CalendarEvent = {
  uid: 'meetup-123@tiny-bee.example',
  sequence: 2,
  start: new Date('2026-12-05T00:00:00Z'),
  end: new Date('2026-12-05T02:00:00Z'),
  summary: 'Friday dinner, finally; all of us',
  location: 'The Pit, 328 W Davie St, Raleigh',
  description: 'The group picked The Pit.\nDirections: https://example.com/a?b=c',
  url: 'https://tiny-bee.example/m/123',
  geo: { lat: 35.7753, lng: -78.6435 },
  stamp: new Date('2026-11-29T15:04:05.678Z'),
}

describe('calendar file', () => {
  it('writes one event in UTC with CRLF line endings', () => {
    const ics = buildIcs(EVENT)
    expect(ics.endsWith('\r\n')).toBe(true)
    expect(ics.split('\r\n').every((line) => !line.includes('\n'))).toBe(true)
    const lines = ics.replace(/\r\n /g, '').split('\r\n')
    expect(lines).toContain('BEGIN:VCALENDAR')
    expect(lines).toContain('METHOD:PUBLISH')
    expect(lines).toContain('UID:meetup-123@tiny-bee.example')
    expect(lines).toContain('SEQUENCE:2')
    expect(lines).toContain('DTSTART:20261205T000000Z')
    expect(lines).toContain('DTEND:20261205T020000Z')
    expect(lines).toContain('DTSTAMP:20261129T150405Z')
    expect(lines).toContain('SUMMARY:Friday dinner\\, finally\\; all of us')
    expect(lines).toContain('LOCATION:The Pit\\, 328 W Davie St\\, Raleigh')
    expect(lines).toContain('GEO:35.775300;-78.643500')
    expect(lines).toContain('URL:https://tiny-bee.example/m/123')
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1)
  })

  it('leaves out the location, place and link when there are none', () => {
    const ics = buildIcs({ ...EVENT, location: null, geo: null, url: null })
    expect(ics).not.toMatch(/LOCATION:|GEO:|URL:/)
  })

  it('escapes text values', () => {
    expect(escapeText('a\\b;c,d\ne\r\nf')).toBe('a\\\\b\\;c\\,d\\ne\\nf')
  })

  it('folds long lines at 75 octets without splitting a character', () => {
    const line = `DESCRIPTION:${'é'.repeat(60)}🐝${'x'.repeat(40)}`
    const folded = fold(line)
    const parts = folded.split('\r\n')
    const encoder = new TextEncoder()
    expect(parts.length).toBeGreaterThan(1)
    for (const [i, part] of parts.entries()) {
      expect(encoder.encode(part).length).toBeLessThanOrEqual(75)
      if (i > 0) expect(part.startsWith(' ')).toBe(true)
    }
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join('')).toBe(line)
    expect(fold('SHORT:line')).toBe('SHORT:line')
  })

  it('formats times', () => {
    expect(icsTime(new Date('2026-01-02T03:04:05.999Z'))).toBe('20260102T030405Z')
  })

  it('links to Google Calendar with the same details', () => {
    const url = new URL(googleCalendarUrl(EVENT))
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render')
    expect(url.searchParams.get('action')).toBe('TEMPLATE')
    expect(url.searchParams.get('dates')).toBe('20261205T000000Z/20261205T020000Z')
    expect(url.searchParams.get('text')).toBe(EVENT.summary)
    expect(url.searchParams.get('location')).toBe(EVENT.location)
    expect(url.searchParams.get('details')).toBe(EVENT.description)
  })

  it('gives directions to the place from wherever the phone is', () => {
    const url = new URL(directionsUrl({ lat: 35.7753, lng: -78.6435 }))
    expect(url.searchParams.get('destination')).toBe('35.7753,-78.6435')
    expect(url.searchParams.has('origin')).toBe(false)
  })

  it("writes the time in the meetup's own zone", () => {
    expect(formatWhen(EVENT.start, 'America/New_York')).toBe('Friday, Dec 4, 7:00 PM EST')
  })
})

describe('calendar invite email', () => {
  const email = (update: boolean) =>
    calendarInviteEmail({
      to: 'ana@example.com',
      title: 'Friday dinner',
      place: 'The Pit',
      when: 'Friday, Dec 4, 7:00 PM EST',
      drive: 'About 25 min by car from Cary, NC.',
      directionsUrl: 'https://www.google.com/maps/dir/?api=1&destination=1,2',
      url: 'https://tiny-bee.example/m/123',
      ics: buildIcs(EVENT),
      update,
      idempotencyKey: 'calendar-1',
    })

  it('attaches the .ics and says where and when', () => {
    const first = email(false)
    expect(first.subject).toBe('"Friday dinner" at The Pit, Friday, Dec 4, 7:00 PM EST')
    expect(first.text).toContain('The group picked The Pit')
    expect(first.text).toContain('About 25 min by car from Cary, NC.')
    expect(first.attachments).toEqual([{ filename: 'meetup.ics', content: buildIcs(EVENT) }])
    expect(email(true).subject.startsWith('Updated: ')).toBe(true)
  })

  it('goes to Resend with the file Base64-encoded', async () => {
    const calls: RequestInit[] = []
    const impl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(init ?? {})
      return Response.json({ id: 'email-1' })
    }) as unknown as typeof fetch
    await resendEmail('re_key', 'tiny-bee <a@example.com>', { fetchImpl: impl }).send(email(false))
    const body = JSON.parse(String(calls[0]!.body)) as { attachments: { filename: string; content: string }[] }
    expect(body.attachments).toHaveLength(1)
    expect(body.attachments[0]!.filename).toBe('meetup.ics')
    expect(Buffer.from(body.attachments[0]!.content, 'base64').toString('utf8')).toBe(buildIcs(EVENT))
  })
})
