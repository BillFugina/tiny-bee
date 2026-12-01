import { VENUE_NEED_LABEL, type NeedStrength, type VenueNeed } from '../../shared/schemas'
import { formatMinutes } from './format'

/** Saved preferences as the server sends them to their owner. */
export interface SavedSummary {
  start: { townId: number; label: string } | null
  maxMinutes: number | null
  exactStart: boolean
  venueNeeds: { need: VenueNeed; strength: NeedStrength }[]
}

/** Short phrases for what's saved, like "From Durham, NC, up to 1 hr" and "Vegan options (must have)". */
export function describeSaved(saved: SavedSummary): string[] {
  const parts: string[] = []
  if (saved.start && saved.maxMinutes) {
    parts.push(`From ${saved.start.label}, up to ${formatMinutes(saved.maxMinutes)}`)
  }
  if (saved.exactStart) parts.push('exact address for drive times')
  for (const n of saved.venueNeeds) {
    parts.push(`${VENUE_NEED_LABEL[n.need]} (${n.strength === 'must' ? 'must have' : 'nice to have'})`)
  }
  return parts
}
