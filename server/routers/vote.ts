import { sendCalendarInvitesLater } from '../meetups/calendar.js'
import {
  castBallot,
  closeVotingAsOrganizer,
  myBallot,
  openVoting,
  reopenShortlist,
  voteStatus,
} from '../meetups/vote.js'
import { castBallotInput, meetupIdInput, myBallotInput, openVotingInput } from '../../shared/schemas.js'
import { meetupChangeProcedure, protectedProcedure, router } from '../trpc.js'

export const voteRouter = router({
  status: protectedProcedure.input(meetupIdInput).query(async ({ ctx, input }) => {
    const status = await voteStatus(ctx.db, input.meetupId, ctx.user.id)
    // Picks up invites still due: a vote that just closed on its deadline,
    // a member who joined after, or a send that failed and can be tried again.
    if (status.phase === 'decided' && status.when && status.result?.winner) {
      await sendCalendarInvitesLater(ctx.db, ctx, input.meetupId)
    }
    return status
  }),
  open: meetupChangeProcedure
    .input(openVotingInput)
    .mutation(({ ctx, input }) => openVoting(ctx.db, input, ctx.user.id)),
  cast: meetupChangeProcedure.input(castBallotInput).mutation(async ({ ctx, input }) => {
    const cast = await castBallot(ctx.db, input, ctx.user.id)
    // The last ballot closes the vote; invites go out if the time is set.
    await sendCalendarInvitesLater(ctx.db, ctx, input.meetupId)
    return cast
  }),
  mine: protectedProcedure.input(myBallotInput).query(({ ctx, input }) => myBallot(ctx.db, input, ctx.user.id)),
  close: meetupChangeProcedure.input(meetupIdInput).mutation(async ({ ctx, input }) => {
    const closed = await closeVotingAsOrganizer(ctx.db, input.meetupId, ctx.user.id)
    await sendCalendarInvitesLater(ctx.db, ctx, input.meetupId)
    return closed
  }),
  /** After a vote with no winner, the organizer puts the shortlist back up for a new one. */
  reopen: meetupChangeProcedure
    .input(meetupIdInput)
    .mutation(({ ctx, input }) => reopenShortlist(ctx.db, input.meetupId, ctx.user.id)),
})
