import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkIcon, CheckCircleIcon } from '../../components/icons'
import { describeSaved } from '../../lib/savedPrefs'
import { useTRPC } from '../../lib/trpc'
import { useInvalidateMeetup } from './useInvalidateMeetup'

/**
 * The member's usual preferences next to this meetup's: save these as their
 * usual, or put their usual on this meetup. New meetups they start or join are
 * filled in from what's saved; changing one meetup never changes it.
 */
export function SavedPreferences({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const invalidateMeetup = useInvalidateMeetup()
  const profile = useQuery(trpc.profile.forMeetup.queryOptions({ meetupId }))
  const refreshProfile = () => queryClient.invalidateQueries({ queryKey: trpc.profile.pathKey() })
  const save = useMutation(trpc.profile.saveFromMeetup.mutationOptions({ onSuccess: refreshProfile }))
  const apply = useMutation(
    trpc.profile.applyToMeetup.mutationOptions({
      onSuccess: async () => {
        await invalidateMeetup()
        // A new start or needs change which places fit, so the next look at results searches again.
        await queryClient.invalidateQueries({ queryKey: trpc.venues.search.pathKey() })
      },
    }),
  )

  if (!profile.data) return null
  const { saved, matchesSaved, canSave } = profile.data
  const busy = save.isPending || apply.isPending
  const error = save.error?.message ?? apply.error?.message

  if (saved && matchesSaved) {
    return (
      <div className="start-summary saved-prefs">
        <span className="start-summary__icon" aria-hidden="true">
          <CheckCircleIcon size={16} />
        </span>
        <span className="start-summary__text small">
          These are your usual preferences. New meetups you start or join fill them in for you.
        </span>
      </div>
    )
  }

  if (!saved) {
    if (!canSave) return null
    return (
      <p className="saved-prefs__offer small">
        <button type="button" className="link" disabled={busy} onClick={() => save.mutate({ meetupId })}>
          {save.isPending ? 'Saving…' : 'Save as my usual'}
        </button>{' '}
        <span className="muted">
          New meetups you start or join will fill in this start, drive and your venue needs. Only you see them.
        </span>
        {error ? <span className="error"> {error}</span> : null}
      </p>
    )
  }

  const summary = describeSaved(saved).join(' · ')
  return (
    <div className="start-summary saved-prefs">
      <span className="start-summary__icon" aria-hidden="true">
        <BookmarkIcon size={16} />
      </span>
      <span className="start-summary__text small">
        {canSave ? 'Different from your usual: ' : 'Your usual: '}
        <strong>{summary || 'no start saved'}</strong>
        {error ? <span className="error"> {error}</span> : null}
      </span>
      <span className="saved-prefs__actions">
        <button type="button" className="link" disabled={busy} onClick={() => apply.mutate({ meetupId })}>
          {apply.isPending ? 'Using…' : 'Use my usual'}
        </button>
        {canSave ? (
          <button type="button" className="link" disabled={busy} onClick={() => save.mutate({ meetupId })}>
            {save.isPending ? 'Saving…' : 'Save these instead'}
          </button>
        ) : null}
      </span>
    </div>
  )
}
