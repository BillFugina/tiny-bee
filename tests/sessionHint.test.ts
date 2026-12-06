import { afterEach, describe, expect, it, vi } from 'vitest'
import { SIGNED_IN_HINT_KEY, rememberSignedIn, wasSignedIn } from '../src/lib/sessionHint.js'

function fakeStorage(blocked = false) {
  const data = new Map<string, string>()
  const guard = () => {
    if (blocked) throw new Error('blocked')
  }
  return {
    data,
    getItem: (k: string) => (guard(), data.get(k) ?? null),
    setItem: (k: string, v: string) => (guard(), void data.set(k, v)),
    removeItem: (k: string) => (guard(), void data.delete(k)),
  }
}

describe('session hint', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('treats a new browser as a visitor, so the home page shows its buttons at once', () => {
    vi.stubGlobal('localStorage', fakeStorage())
    expect(wasSignedIn()).toBe(false)
  })

  it('remembers a sign-in and forgets it after signing out', () => {
    const storage = fakeStorage()
    vi.stubGlobal('localStorage', storage)
    rememberSignedIn(true)
    expect(storage.data.get(SIGNED_IN_HINT_KEY)).toBe('1')
    expect(wasSignedIn()).toBe(true)
    rememberSignedIn(false)
    expect(storage.data.has(SIGNED_IN_HINT_KEY)).toBe(false)
    expect(wasSignedIn()).toBe(false)
  })

  it('falls back to the visitor page when site data is blocked', () => {
    vi.stubGlobal('localStorage', fakeStorage(true))
    expect(() => rememberSignedIn(true)).not.toThrow()
    expect(wasSignedIn()).toBe(false)
  })
})
