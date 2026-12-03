import { describe, expect, it } from 'vitest'
import { DRIVE_LIMIT, DRIVE_PRESETS, startFields } from '../shared/schemas.js'

describe('longest-drive quick picks', () => {
  it('are all valid drive limits that the slider can also land on', () => {
    for (const m of DRIVE_PRESETS) {
      expect(m).toBeGreaterThanOrEqual(DRIVE_LIMIT.min)
      expect(m).toBeLessThanOrEqual(DRIVE_LIMIT.max)
      expect(m % 5).toBe(0)
      expect(startFields.safeParse({ townId: 1, maxMinutes: m }).success).toBe(true)
    }
  })
})
