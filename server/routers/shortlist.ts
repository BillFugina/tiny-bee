import { removeItem, viewShortlist } from '../meetups/shortlist.js'
import { meetupIdInput, shortlistItemInput } from '../../shared/schemas.js'
import { meetupChangeProcedure, protectedProcedure, router } from '../trpc.js'

export const shortlistRouter = router({
  list: protectedProcedure
    .input(meetupIdInput)
    .query(({ ctx, input }) => viewShortlist(ctx.db, input.meetupId, ctx.user.id)),
  remove: meetupChangeProcedure
    .input(shortlistItemInput)
    .mutation(({ ctx, input }) => removeItem(ctx.db, input, ctx.user.id)),
})
