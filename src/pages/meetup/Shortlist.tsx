import { useMutation, useQuery } from '@tanstack/react-query'
import { MapPinIcon, UsersIcon, XIcon } from '../../components/icons'
import { useTRPC } from '../../lib/trpc'
import { useInvalidateMeetup } from './useInvalidateMeetup'
import { useVenueRatings, VenueRating } from './VenueRating'

export function Shortlist({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const invalidate = useInvalidateMeetup()
  const shortlist = useQuery(trpc.shortlist.list.queryOptions({ meetupId }))
  const remove = useMutation(trpc.shortlist.remove.mutationOptions({ onSuccess: invalidate }))
  const venueIds = shortlist.data?.items.filter((i) => i.venue).map((i) => i.id) ?? []
  const ratings = useVenueRatings(meetupId, [], venueIds)

  if (!shortlist.data) {
    return shortlist.error ? <p className="error">{shortlist.error.message}</p> : null
  }
  const { items, max, phase, kind } = shortlist.data
  return (
    <section className="card shortlist" aria-labelledby="shortlist-title">
      <header className="shortlist__head">
        <div>
          <h3 id="shortlist-title">
            Shortlist <span className="count-pill">{items.length}</span>
          </h3>
          <p className="muted small">
            {kind === 'venue' ? 'Venues the group is considering' : 'Towns or venues the group is considering'}
          </p>
        </div>
        <span className="shortlist__icon" aria-hidden="true">
          <UsersIcon size={18} />
        </span>
      </header>
      {items.length === 0 ? (
        <p className="shortlist__empty">Nothing yet. Add towns from the fairest list, or venues found in them.</p>
      ) : (
        <ul className="shortlist__items">
          {items.map((item) => (
            <li key={item.id} id={`shortlist-item-${item.id}`} className="shortlist__item">
              <span className="shortlist__pin" aria-hidden="true">
                <MapPinIcon size={16} />
              </span>
              <span className="shortlist__text">
                <strong>{item.venue ? item.venue.name : item.label}</strong>
                {item.venue ? (
                  <span className="muted small">
                    {[item.venue.category, item.venue.town].filter(Boolean).join(' · ')}
                    {item.venue.suitsEveryone ? '' : ' · may not suit everyone'}
                  </span>
                ) : null}
                {item.venue ? <VenueRating rating={ratings[item.id]} /> : null}
                <span className="muted small">Added by {item.addedBy}</span>
                {item.note ? <span className="shortlist__note">{item.note}</span> : null}
              </span>
              {item.canRemove ? (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${item.label}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate({ meetupId, itemId: item.id })}
                >
                  <XIcon size={16} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {phase === 'planning' ? (
        <p className="muted small">
          {items.length} of {max} places.
          {kind === 'venue'
            ? ' The winning venue settles the town.'
            : kind === 'town'
              ? ' A shortlist holds towns or venues, not both.'
              : ''}
        </p>
      ) : null}
      {remove.error ? <span className="error">{remove.error.message}</span> : null}
    </section>
  )
}
