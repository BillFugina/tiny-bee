/** Venue cards a phone shows at first, and adds with each "Show more places". */
export const PHONE_VENUE_STEP = 5

/**
 * How many of the loaded venues to show. A phone starts with a few, so the
 * list stays short; wider screens show every venue the search loaded.
 */
export function venuesOnScreen(loaded: number, revealed: number, phone: boolean): number {
  return phone ? Math.min(loaded, revealed) : loaded
}

/**
 * What "Show more places" does next: show more of the venues already loaded,
 * load another page from the search, or nothing because there's no more.
 */
export function nextVenueStep(args: {
  loaded: number
  revealed: number
  phone: boolean
  /** The search has more venues than it loaded and may load another page. */
  canLoadMore: boolean
}): 'reveal' | 'load' | 'none' {
  const { loaded, revealed, phone, canLoadMore } = args
  if (venuesOnScreen(loaded, revealed, phone) < loaded) return 'reveal'
  return canLoadMore ? 'load' : 'none'
}
