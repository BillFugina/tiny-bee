import { myCalendar, sendCalendarInvitesLater, setMeetupTime } from '../meetups/calendar.js'
import { meetupIdInput, setMeetupTimeInput } from '../../shared/schemas.js'
import { meetupChangeProcedure, protectedProcedure, router } from '../trpc.js'

export const calendarRouter = router({
  /** This member's .ics file and Google Calendar link, or null until the place and time are both set. */
  mine: protectedProcedure
    .input(meetupIdInput)
    .query(({ ctx, input }) => myCalendar(ctx.db, ctx, input.meetupId, ctx.user.id)),
  /** Organizer only. Sets when the group meets; once decided, members are emailed the invite or an update. */
  setTime: meetupChangeProcedure.input(setMeetupTimeInput).mutation(async ({ ctx, input }) => {
    const saved = await setMeetupTime(ctx.db, input, ctx.user.id)
    await sendCalendarInvitesLater(ctx.db, ctx, input.meetupId)
    return saved
  }),
})
