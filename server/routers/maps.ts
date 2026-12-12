import { meetupIdInput } from '../../shared/schemas.js'
import { meetupMapPeople } from '../meetups/maps.js'
import { protectedProcedure, publicProcedure, router } from '../trpc.js'

export const mapsRouter = router({
  /**
   * The browser key and Map ID for Google maps, or null when maps are off. The
   * key is restricted by HTTP referrer to this app's addresses, so it is meant
   * to be in the page. Open to signed-out visitors too, so the sample meetup
   * can show its made-up places on a map.
   */
  config: publicProcedure.query(({ ctx }) => ctx.maps?.browser ?? null),
  /** Each member's town pin and drive-reach area, for the fair towns map. */
  people: protectedProcedure
    .input(meetupIdInput)
    .query(({ ctx, input }) => meetupMapPeople(ctx.db, input, ctx.user.id, ctx.maps?.reach)),
})
