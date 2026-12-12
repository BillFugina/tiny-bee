import { useSyncExternalStore } from 'react'

/** Matches the CSS breakpoint for phones. */
export const PHONE_LAYOUT_QUERY = '(max-width: 640px)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia(PHONE_LAYOUT_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/** Whether the screen is phone width. Prerendering has no screen, so it assumes not. */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(PHONE_LAYOUT_QUERY).matches,
    () => false,
  )
}
