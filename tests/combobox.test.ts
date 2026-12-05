import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { comboboxKey, moveActive } from '../src/lib/combobox.js'

describe('moving through suggestions', () => {
  it('starts at the top going down and at the bottom going up', () => {
    expect(moveActive(-1, 4, 1)).toBe(0)
    expect(moveActive(-1, 4, -1)).toBe(3)
  })

  it('wraps at both ends', () => {
    expect(moveActive(3, 4, 1)).toBe(0)
    expect(moveActive(0, 4, -1)).toBe(3)
  })

  it('has nothing to highlight in an empty list', () => {
    expect(moveActive(-1, 0, 1)).toBe(-1)
    expect(moveActive(2, 0, -1)).toBe(-1)
  })

  it('always lands on a real suggestion', () => {
    fc.assert(
      fc.property(fc.integer({ min: -5, max: 50 }), fc.integer({ min: 1, max: 40 }), fc.boolean(), (a, n, down) => {
        const next = moveActive(a, n, down ? 1 : -1)
        expect(next).toBeGreaterThanOrEqual(0)
        expect(next).toBeLessThan(n)
      }),
    )
  })
})

describe('combobox keys', () => {
  const open = { open: true, active: -1, count: 3 }

  it('opens a closed list with the arrow keys', () => {
    expect(comboboxKey('ArrowDown', { open: false, active: -1, count: 3 })).toEqual({ type: 'open', active: 0 })
    expect(comboboxKey('ArrowUp', { open: false, active: -1, count: 3 })).toEqual({ type: 'open', active: 2 })
    expect(comboboxKey('ArrowDown', { open: false, active: -1, count: 0 })).toEqual({ type: 'open', active: -1 })
  })

  it('moves the highlight in an open list', () => {
    expect(comboboxKey('ArrowDown', open)).toEqual({ type: 'move', active: 0 })
    expect(comboboxKey('ArrowDown', { ...open, active: 0 })).toEqual({ type: 'move', active: 1 })
    expect(comboboxKey('ArrowUp', { ...open, active: 0 })).toEqual({ type: 'move', active: 2 })
  })

  it('picks the highlighted suggestion with Enter', () => {
    expect(comboboxKey('Enter', { ...open, active: 1 })).toEqual({ type: 'pick', index: 1 })
  })

  it('leaves Enter alone when nothing is highlighted, so the form still submits', () => {
    expect(comboboxKey('Enter', open)).toEqual({ type: 'none' })
    expect(comboboxKey('Enter', { open: false, active: 1, count: 3 })).toEqual({ type: 'none' })
    expect(comboboxKey('Enter', { open: true, active: 5, count: 3 })).toEqual({ type: 'none' })
  })

  it('closes with Escape only when the list is open', () => {
    expect(comboboxKey('Escape', open)).toEqual({ type: 'close' })
    expect(comboboxKey('Escape', { ...open, open: false })).toEqual({ type: 'none' })
  })

  it('ignores every other key, so typing and the caret keys work as usual', () => {
    for (const key of ['a', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'Tab', 'Backspace']) {
      expect(comboboxKey(key, { ...open, active: 1 })).toEqual({ type: 'none' })
    }
  })
})
