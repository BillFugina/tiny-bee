import {
  clearMyExactStart,
  createMeetup,
  fairAreas,
  getMeetup,
  invitePreview,
  joinMeetup,
  listMyMeetups,
  previewMeetup,
  setMyExactStart,
  setMyStart,
  suggestAddresses,
} from '../meetups/meetups.js'
import { rateLimiter } from '../places/address.js'
import {
  addressSearchInput,
  createMeetupInput,
  fairAreasInput,
  meetupIdInput,
  setExactStartInput,
  setStartInput,
} from '../../shared/schemas.js'
import { meetupChangeProcedure, protectedProcedure, publicProcedure, router } from '../trpc.js'

/** Each lookup costs a Geoapify credit; a debounced search box stays well under this. */
const addressLookups = rateLimiter({ limit: 30, windowMs: 60_000 })

export const meetupsRouter = router({
  create: protectedProcedure
    .input(createMeetupInput)
    .mutation(({ ctx, input }) => createMeetup(ctx.db, input, ctx.user.id)),
  listMine: protectedProcedure.query(({ ctx }) => listMyMeetups(ctx.db, ctx.user.id)),
  /** For the invite link before sign-in: title and organizer only. */
  invitePreview: publicProcedure.input(meetupIdInput).query(({ ctx, input }) => invitePreview(ctx.db, input.meetupId)),
  preview: protectedProcedure
    .input(meetupIdInput)
    .query(({ ctx, input }) => previewMeetup(ctx.db, input.meetupId, ctx.user.id)),
  join: meetupChangeProcedure
    .input(meetupIdInput)
    .mutation(({ ctx, input }) => joinMeetup(ctx.db, input.meetupId, ctx.user.id)),
  get: protectedProcedure.input(meetupIdInput).query(async ({ ctx, input }) => ({
    ...(await getMeetup(ctx.db, input.meetupId, ctx.user.id)),
    /** Whether the exact-address option can be offered on this deployment. */
    addressSearch: !!ctx.addressSearch,
  })),
  setMyStart: meetupChangeProcedure
    .input(setStartInput)
    .mutation(({ ctx, input }) => setMyStart(ctx.db, ctx.towns, input, ctx.user.id)),
  suggestAddresses: protectedProcedure
    .input(addressSearchInput)
    .query(({ ctx, input }) =>
      suggestAddresses(ctx.db, ctx.addressSearch, (id) => addressLookups.take(id), input, ctx.user.id),
    ),
  setMyExactStart: meetupChangeProcedure
    .input(setExactStartInput)
    .mutation(({ ctx, input }) => setMyExactStart(ctx.db, input, ctx.user.id)),
  clearMyExactStart: meetupChangeProcedure
    .input(meetupIdInput)
    .mutation(({ ctx, input }) => clearMyExactStart(ctx.db, input.meetupId, ctx.user.id)),
  fairAreas: protectedProcedure
    .input(fairAreasInput)
    .query(({ ctx, input }) => fairAreas(ctx.db, ctx.towns, input, ctx.user.id, ctx.travelTimes)),
})
