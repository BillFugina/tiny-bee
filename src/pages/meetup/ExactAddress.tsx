import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ADDRESS_QUERY_MIN } from '../../../shared/schemas'
import { CarIcon, MapPinIcon, NavigationIcon } from '../../components/icons'
import { useCombobox } from '../../lib/useCombobox'
import { useDebounced } from '../../lib/useDebounced'
import { useTRPC } from '../../lib/trpc'

/**
 * The optional exact address behind a member's drive times. It's looked up on
 * the server, saved only as a point rounded to about 100 m (never the address),
 * and never shown to anyone else; other members keep seeing just the town.
 */
export function ExactAddress({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const meetup = useQuery(trpc.meetups.get.queryOptions({ meetupId }))
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [showSuggestions, setShowSuggestions] = useState(false)
  const query = useDebounced(text.trim(), 350)
  const suggestions = useQuery(
    trpc.meetups.suggestAddresses.queryOptions(
      { meetupId, q: query },
      { enabled: open && showSuggestions && query.length >= ADDRESS_QUERY_MIN, retry: false, staleTime: 60_000 },
    ),
  )
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.meetups.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.profile.forMeetup.pathKey() }),
    ])
  const save = useMutation(
    trpc.meetups.setMyExactStart.mutationOptions({
      onSuccess: async () => {
        await refresh()
        setOpen(false)
        setText('')
      },
    }),
  )
  const clear = useMutation(trpc.meetups.clearMyExactStart.mutationOptions({ onSuccess: refresh }))
  const typedEnough = query.length >= ADDRESS_QUERY_MIN
  // Suggestions for older text stay hidden until the debounce catches up, so a click can't save a stale address.
  const current = showSuggestions && typedEnough && text.trim() === query
  const combobox = useCombobox({
    options: suggestions.data ?? [],
    open: open && current,
    optionKey: (s) => s.id,
    query,
    onOpen: () => setShowSuggestions(true),
    onClose: () => setShowSuggestions(false),
    onPick: (s) => {
      // Only a picked suggestion counts; typed text alone is never saved.
      setText(s.label)
      setShowSuggestions(false)
      save.mutate({ meetupId, lat: s.lat, lng: s.lng })
    },
  })

  if (!meetup.data?.addressSearch) return null

  if (meetup.data.myExactStart && !open) {
    return (
      <div className="start-summary exact-address">
        <span className="start-summary__icon" aria-hidden="true">
          <CarIcon size={16} />
        </span>
        <span className="start-summary__text">
          Drive times start from your exact address. Other members still see your town, never your address.
          {clear.error ? <span className="error"> {clear.error.message}</span> : null}
        </span>
        <button type="button" className="link" disabled={clear.isPending} onClick={() => setOpen(true)}>
          Change
        </button>
        <button type="button" className="link" disabled={clear.isPending} onClick={() => clear.mutate({ meetupId })}>
          {clear.isPending ? 'Removing…' : 'Remove'}
        </button>
      </div>
    )
  }

  if (!open) {
    return (
      <p className="exact-address__offer small">
        <button type="button" className="link" onClick={() => setOpen(true)}>
          Use my exact address for drive times
        </button>{' '}
        <span className="muted">Optional, and private to you.</span>
      </p>
    )
  }

  return (
    <div className="start-form exact-address">
      <div className="autocomplete">
        <label className="field-label" htmlFor="exact-address">
          {meetup.data.myExactStart ? 'Your new exact address' : 'Your exact address'}
        </label>
        <div className="search-field">
          <MapPinIcon size={18} />
          <input
            id="exact-address"
            value={text}
            autoComplete="street-address"
            placeholder="Start typing your street address"
            disabled={save.isPending}
            {...combobox.inputProps}
            onChange={(e) => {
              setText(e.target.value)
              setShowSuggestions(true)
            }}
            onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
          />
        </div>
        {current && suggestions.data?.length ? (
          <ul className="suggestions" aria-label="Matching addresses" {...combobox.listProps}>
            {suggestions.data.map((s, i) => (
              <li key={s.id} {...combobox.optionProps(i)}>
                <span className="suggestions__icon" aria-hidden="true">
                  <NavigationIcon size={15} />
                </span>
                {s.label}
              </li>
            ))}
          </ul>
        ) : null}
        {current && suggestions.data?.length === 0 ? (
          <span className="muted small">
            No addresses match near your town. Check the street name, or add the town after a comma.
          </span>
        ) : null}
        {suggestions.error ? (
          <span className="error">
            {suggestions.error.message}{' '}
            <button
              type="button"
              className="link"
              // Keep focus in the address box, so its blur doesn't hide the matches the retry brings back.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setShowSuggestions(true)
                void suggestions.refetch()
              }}
            >
              Try again
            </button>
          </span>
        ) : null}
        {save.error ? <span className="error">{save.error.message}</span> : null}
      </div>
      <p className="muted small">
        Your address goes to Geoapify to look it up. Tiny Bee keeps only a point within about 100 m, never the address,
        and no one else in the group sees it.
      </p>
      <div className="start-form__actions">
        <button
          type="button"
          className="link"
          onClick={() => {
            setOpen(false)
            setText('')
          }}
        >
          Cancel
        </button>
        {save.isPending ? <span className="muted small">Saving…</span> : null}
      </div>
    </div>
  )
}
