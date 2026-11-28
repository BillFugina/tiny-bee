import { useQueries, useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '../../../server/routers/index.js'
import { VENUE_PAGE } from '../../../shared/schemas'
import { StarIcon } from '../../components/icons'
import { useTRPC } from '../../lib/trpc'

type Rating = NonNullable<inferRouterOutputs<AppRouter>['venues']['ratings']['ratings'][string]>

/**
 * Google stars, prices and descriptions for venues on screen, keyed by place
 * id (search) or item id (shortlist). Search results are looked up a page at
 * a time, so "Show more" only looks up the new page.
 */
export function useVenueRatings(meetupId: string, venueTokens: string[], itemIds: string[] = []) {
  const trpc = useTRPC()
  const available = useQuery(trpc.venues.available.queryOptions())
  const pages: { venueTokens: string[]; itemIds: string[] }[] = []
  for (let i = 0; i < venueTokens.length; i += VENUE_PAGE) {
    pages.push({ venueTokens: venueTokens.slice(i, i + VENUE_PAGE), itemIds: [] })
  }
  if (itemIds.length) pages.push({ venueTokens: [], itemIds })
  const results = useQueries({
    queries: pages.map((page) =>
      trpc.venues.ratings.queryOptions(
        { meetupId, ...page },
        {
          enabled: !!available.data?.ratings,
          // Google's terms don't allow caching its place details, so they're
          // held only while on screen and dropped as soon as nothing shows
          // them. While shown they aren't fetched again on focus, since Google
          // bills each lookup.
          staleTime: Infinity,
          gcTime: 0,
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
          retry: false,
        },
      ),
    ),
  })
  return Object.assign({}, ...results.map((r) => r.data?.ratings ?? {})) as Record<string, Rating | null>
}

const count = new Intl.NumberFormat('en-US')

/**
 * Google's short description, then "★ 4.5 (1,203) · $$ · $20–30 a person ·
 * Google Maps", with whatever Google has.
 */
export function VenueRating({ rating }: { rating: Rating | null | undefined }) {
  if (!rating) return null
  const price = [rating.priceLevel, rating.priceRange ? `${rating.priceRange} a person` : null].filter(Boolean)
  if (rating.rating === null && !price.length && !rating.summary) return null
  return (
    <>
      {rating.summary ? <p className="venue-details__line venue-summary">{rating.summary}</p> : null}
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
    </>
  )
}
