import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { VENUE_NEED_LABEL, VENUE_NEEDS, type NeedStrength, type VenueNeed } from '../../../shared/schemas'
import { LockIcon } from '../../components/icons'
import { useTRPC } from '../../lib/trpc'
import { useInvalidateMeetup } from './useInvalidateMeetup'

const CHOICES: { value: NeedStrength | 'none'; label: string }[] = [
  { value: 'none', label: 'No' },
  { value: 'nice', label: 'Nice to have' },
  { value: 'must', label: 'Must have' },
]

/**
 * This member's private venue needs. Must-haves quietly leave out places the
 * map says lack them, for the whole group's search; nice-to-haves move places
 * up. Nobody else ever sees whose need it is.
 */
export function VenueNeeds({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const invalidate = useInvalidateMeetup()
  const mine = useQuery(trpc.venues.myNeeds.queryOptions({ meetupId }))
  const save = useMutation(
    trpc.venues.setMyNeeds.mutationOptions({
      onSuccess: async () => {
        await invalidate()
        // Needs change which places fit, so the next look at results searches again.
        await queryClient.invalidateQueries({ queryKey: trpc.venues.search.pathKey() })
      },
    }),
  )
  const current = new Map((mine.data?.needs ?? []).map((n) => [n.need, n.strength]))

  const choose = (need: VenueNeed, value: NeedStrength | 'none') => {
    const next = new Map(current)
    if (value === 'none') next.delete(need)
    else next.set(need, value)
    save.mutate({ meetupId, needs: [...next].map(([n, strength]) => ({ need: n, strength })) })
  }

  return (
    <section className="card venue-needs" aria-labelledby="venue-needs-title">
      <header className="venue-needs__head">
        <div>
          <h3 id="venue-needs-title">Your venue needs</h3>
          <p className="muted small">
            Must-haves leave out places that lack them. Nice-to-haves move places up. Nobody else sees whose need it is.
          </p>
        </div>
        <span className="venue-needs__lock" aria-hidden="true">
          <LockIcon size={18} />
        </span>
      </header>
      {mine.error ? <p className="error">{mine.error.message}</p> : null}
      <ul className="venue-needs__list">
        {VENUE_NEEDS.map((need) => {
          const value = current.get(need) ?? 'none'
          return (
            <li key={need} className="venue-needs__row">
              <span id={`need-${need}`} className="venue-needs__label">
                {VENUE_NEED_LABEL[need]}
              </span>
              <div className="segmented" role="radiogroup" aria-labelledby={`need-${need}`}>
                {CHOICES.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    role="radio"
                    aria-checked={value === c.value}
                    className={value === c.value ? 'segmented__option segmented__option--on' : 'segmented__option'}
                    disabled={!mine.data || save.isPending}
                    onClick={() => value !== c.value && choose(need, c.value)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </li>
          )
        })}
      </ul>
      <p className="muted small">Map details are often missing, so a place with an unknown answer still shows.</p>
      {save.error ? <span className="error">{save.error.message}</span> : null}
    </section>
  )
}
