import { meetupIdInput } from '../../shared/schemas.js'
import {
  applyProfileToMeetup,
  clearMyProfile,
  forgetSavedExactStart,
  myProfile,
  profileForMeetup,
  saveProfileFromMeetup,
} from '../meetups/profile.js'
import { meetupChangeProcedure, protectedProcedure, router } from '../trpc.js'

/** The caller's own saved preferences. There is no way to read anyone else's. */
export const profileRouter = router({
  mine: protectedProcedure.query(({ ctx }) => myProfile(ctx.db, ctx.user.id)),
  forMeetup: protectedProcedure
    .input(meetupIdInput)
    .query(({ ctx, input }) => profileForMeetup(ctx.db, input.meetupId, ctx.user.id)),
  /** Saving changes nothing in the meetup itself, so nobody else needs to refresh. */
  saveFromMeetup: protectedProcedure
    .input(meetupIdInput)
    .mutation(({ ctx, input }) => saveProfileFromMeetup(ctx.db, input.meetupId, ctx.user.id)),
  // A new start and needs change the group's fair areas and venues, so others refresh.
  applyToMeetup: meetupChangeProcedure
    .input(meetupIdInput)
    .mutation(({ ctx, input }) => applyProfileToMeetup(ctx.db, input.meetupId, ctx.user.id)),
  forgetExactStart: protectedProcedure.mutation(({ ctx }) => forgetSavedExactStart(ctx.db, ctx.user.id)),
  clear: protectedProcedure.mutation(({ ctx }) => clearMyProfile(ctx.db, ctx.user.id)),
})
