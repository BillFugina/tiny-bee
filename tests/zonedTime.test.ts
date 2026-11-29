import { describe, expect, it } from 'vitest'
import { fromWallClock, wallClock } from '../shared/zonedTime.js'

describe('wall-clock times in a time zone', () => {
  it('reads an instant on a clock in another zone', () => {
    const instant = new Date('2026-12-06T00:00:00Z')
    expect(wallClock(instant, 'America/New_York')).toEqual({ date: '2026-12-05', time: '19:00' })
    expect(wallClock(instant, 'Asia/Tokyo')).toEqual({ date: '2026-12-06', time: '09:00' })
    expect(wallClock(instant, 'UTC')).toEqual({ date: '2026-12-06', time: '00:00' })
  })

  it('turns a date and time in a zone into the right instant, either side of daylight saving', () => {
    expect(fromWallClock('2026-12-05', '19:00', 'America/New_York')?.toISOString()).toBe('2026-12-06T00:00:00.000Z')
    expect(fromWallClock('2026-07-04', '19:00', 'America/New_York')?.toISOString()).toBe('2026-07-04T23:00:00.000Z')
    expect(fromWallClock('2026-07-04', '19:00', 'Australia/Sydney')?.toISOString()).toBe('2026-07-04T09:00:00.000Z')
    expect(fromWallClock('2026-03-29', '02:30', 'Europe/London')?.toISOString()).toBe('2026-03-29T01:30:00.000Z')
  })

  it('round-trips through the clock', () => {
    for (const zone of ['America/Los_Angeles', 'Europe/Berlin', 'Asia/Kolkata']) {
      const instant = new Date('2026-11-01T17:45:00Z')
      const { date, time } = wallClock(instant, zone)
      expect(fromWallClock(date, time, zone)?.getTime()).toBe(instant.getTime())
    }
  })

  it('lands a time skipped by the clocks going forward just after the change', () => {
    // 2:30 AM doesn't exist in New York on 2026-03-08; it comes out as 3:30 AM EDT.
    expect(fromWallClock('2026-03-08', '02:30', 'America/New_York')?.toISOString()).toBe('2026-03-08T07:30:00.000Z')
  })

  it('refuses input that is not a date and time', () => {
    expect(fromWallClock('', '19:00', 'UTC')).toBeNull()
    expect(fromWallClock('2026-12-05', '7pm', 'UTC')).toBeNull()
  })
})
