import {
  addOwnVenueInput,
  addVenueInput,
  findVenueInput,
  meetupIdInput,
  setVenueNeedsInput,
  venueRatingsInput,
  venueSearchInput,
} from '../../shared/schemas.js'
import { myVenueNeeds, setMyVenueNeeds } from '../meetups/needs.js'
import { venueRatings } from '../meetups/ratings.js'
import { addOwnVenue, addVenue, findVenue, searchVenues, shortlistTimes } from '../meetups/venues.js'
import { meetupChangeProcedure, protectedProcedure, router } from '../trpc.js'

export const venuesRouter = router({
  /** Whether venue search can be offered on this deployment. */
  available: protectedProcedure.query(({ ctx }) => ({ search: !!ctx.venues?.search, ratings: !!ctx.venues?.ratings })),
  /** The caller's own needs. Nobody else's are ever sent. */
  myNeeds: protectedProcedure
    .input(meetupIdInput)
    .query(async ({ ctx, input }) => ({ needs: await myVenueNeeds(ctx.db, input.meetupId, ctx.user.id) })),
  // A change of needs can change who a shortlisted venue suits, so others refresh.
  setMyNeeds: meetupChangeProcedure
    .input(setVenueNeedsInput)
    .mutation(({ ctx, input }) => setMyVenueNeeds(ctx.db, input, ctx.user.id)),
  search: protectedProcedure
    .input(venueSearchInput)
    .query(({ ctx, input }) => searchVenues(ctx.db, ctx.towns, ctx.venues, ctx.travelTimes, input, ctx.user.id)),
  find: protectedProcedure
    .input(findVenueInput)
    .query(({ ctx, input }) => findVenue(ctx.db, ctx.towns, ctx.venues, input, ctx.user.id)),
  add: meetupChangeProcedure
    .input(addVenueInput)
    .mutation(({ ctx, input }) => addVenue(ctx.db, ctx.towns, ctx.venues, input, ctx.user.id)),
  addOwn: meetupChangeProcedure
    .input(addOwnVenueInput)
    .mutation(({ ctx, input }) => addOwnVenue(ctx.db, ctx.towns, input, ctx.user.id)),
  /** Google stars and prices for venues on screen. Empty without a Google key. */
  ratings: protectedProcedure
    .input(venueRatingsInput)
    .query(({ ctx, input }) => venueRatings(ctx.db, ctx.venues, input, ctx.user.id)),
  shortlistTimes: protectedProcedure
    .input(meetupIdInput)
    .query(({ ctx, input }) => shortlistTimes(ctx.db, input, ctx.user.id, ctx.travelTimes)),
})
