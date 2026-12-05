/**
 * Keyboard rules for a text box with a list of suggestions under it, the
 * WAI-ARIA combobox pattern: Down and Up move through the list (wrapping at
 * the ends), Enter picks the highlighted one, Escape closes the list.
 * Kept free of React so it can be tested on its own.
 */

export type ComboboxState = { open: boolean; active: number; count: number }

export type ComboboxAction =
  | { type: 'none' }
  | { type: 'open'; active: number }
  | { type: 'move'; active: number }
  | { type: 'pick'; index: number }
  | { type: 'close' }

export function moveActive(active: number, count: number, step: 1 | -1): number {
  if (count <= 0) return -1
  if (active < 0 || active >= count) return step === 1 ? 0 : count - 1
  return (active + step + count) % count
}

export function comboboxKey(key: string, { open, active, count }: ComboboxState): ComboboxAction {
  switch (key) {
    case 'ArrowDown':
    case 'ArrowUp': {
      const step = key === 'ArrowDown' ? 1 : -1
      if (!open) return { type: 'open', active: count > 0 ? moveActive(-1, count, step) : -1 }
      return count > 0 ? { type: 'move', active: moveActive(active, count, step) } : { type: 'none' }
    }
    case 'Enter':
      return open && active >= 0 && active < count ? { type: 'pick', index: active } : { type: 'none' }
    case 'Escape':
      return open ? { type: 'close' } : { type: 'none' }
    default:
      return { type: 'none' }
  }
}
