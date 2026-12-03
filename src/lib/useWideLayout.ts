import { useSyncExternalStore } from 'react'

/** Matches the CSS breakpoint where the venues step gets its side column. */
export const WIDE_LAYOUT_QUERY = '(min-width: 980px)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia(WIDE_LAYOUT_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/**
 * Whether the screen is wide enough for the venues step's side column. Below
 * it, the shortlist gets a bar pinned to the bottom and the needs move above
 * the venues. Prerendering has no screen, so it assumes wide.
 */
export function useWideLayout(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE_LAYOUT_QUERY).matches,
    () => true,
  )
}
