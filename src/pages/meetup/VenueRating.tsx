import { useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '../../../server/routers/index.js'
import { StarIcon } from '../../components/icons'
import { useTRPC } from '../../lib/trpc'

type Rating = NonNullable<inferRouterOutputs<AppRouter>['venues']['ratings']['ratings'][string]>

/**
 * Google bills every lookup and its terms don't allow storing what comes back,
 * so ratings live only in this page's memory, for half an hour.
 */
const RATINGS_STALE_MS = 30 * 60_000

/** Google stars and prices for venues on screen, keyed by place id (search) or item id (shortlist). */
export function useVenueRatings(meetupId: string, venueTokens: string[], itemIds: string[] = []) {
  const trpc = useTRPC()
  const available = useQuery(trpc.venues.available.queryOptions())
  const ratings = useQuery(
    trpc.venues.ratings.queryOptions(
      { meetupId, venueTokens, itemIds },
      {
        enabled: !!available.data?.ratings && venueTokens.length + itemIds.length > 0,
        staleTime: RATINGS_STALE_MS,
        gcTime: 2 * RATINGS_STALE_MS,
        retry: false,
      },
    ),
  )
  return ratings.data?.ratings ?? {}
}

const count = new Intl.NumberFormat('en-US')

/** "★ 4.5 (1,203) · $$ · $20–30 a person · Google Maps", with whatever Google has. */
export function VenueRating({ rating }: { rating: Rating | null | undefined }) {
  if (!rating) return null
  const price = [rating.priceLevel, rating.priceRange ? `${rating.priceRange} a person` : null].filter(Boolean)
  if (rating.rating === null && !price.length) return null
  return (
    <p className="venue-details__line venue-rating">
      {rating.rating !== null ? (
        <span className="venue-rating__stars">
          <StarIcon size={14} />
          <strong>{rating.rating.toFixed(1)}</strong>
          {rating.ratingCount !== null ? <span className="muted">({count.format(rating.ratingCount)})</span> : null}
        </span>
      ) : null}
      {price.length ? <span>{price.join(' · ')}</span> : null}
      {rating.mapsUrl ? (
        <a href={rating.mapsUrl} target="_blank" rel="noopener noreferrer nofollow" className="muted">
          Google Maps
        </a>
      ) : (
        <span className="muted">Google Maps</span>
      )}
    </p>
  )
}
