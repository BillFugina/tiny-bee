import { useQueryClient } from '@tanstack/react-query'
import { useTRPC } from '../../lib/trpc'

/** Refreshes everything the meetup page shows after a change. */
export function useInvalidateMeetup() {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.meetups.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.shortlist.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.vote.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.calendar.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.invites.list.pathKey() }),
      // Not the venue search itself: each search costs map credits, so it reruns only when asked.
      queryClient.invalidateQueries({ queryKey: trpc.venues.shortlistTimes.pathKey() }),
      // A new start or drive limit moves a member's pin and area.
      queryClient.invalidateQueries({ queryKey: trpc.maps.people.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.venues.myNeeds.pathKey() }),
      // Whether this meetup still matches the member's saved preferences.
      queryClient.invalidateQueries({ queryKey: trpc.profile.forMeetup.pathKey() }),
    ])
}
