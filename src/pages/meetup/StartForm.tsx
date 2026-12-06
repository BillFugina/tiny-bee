import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { DRIVE_LIMIT, DRIVE_PRESETS, startFields } from '../../../shared/schemas'
import { MapPinIcon, NavigationIcon } from '../../components/icons'
import { formatMinutes } from '../../lib/format'
import { useIsSample } from '../../lib/sample'
import { useCombobox } from '../../lib/useCombobox'
import { useDebounced } from '../../lib/useDebounced'
import { useTRPC } from '../../lib/trpc'
import { FieldErrors } from './FieldErrors'

/**
 * Where the member starts and the longest drive they'd make. The planner chat
 * asks the same thing, so while the chat is on and nothing is saved yet the
 * form waits behind "Prefer a form?" instead of offering a second way at once.
 */
export function StartForm(props: {
  meetupId: string
  start: { townId: number; label: string } | null
  maxMinutes: number | null
}) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const isSample = useIsSample()
  const [townText, setTownText] = useState(props.start?.label ?? '')
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [editing, setEditing] = useState(false)
  const townInput = useRef<HTMLInputElement>(null)
  // Same query as the chat above, so this shares its cache rather than fetching twice.
  const checkin = useQuery(trpc.checkin.history.queryOptions({ meetupId: props.meetupId }))
  const chatOn = checkin.data?.enabled === true
  const query = useDebounced(townText.trim(), 250)
  const suggestions = useQuery(
    trpc.places.search.queryOptions({ q: query }, { enabled: showSuggestions && query.length >= 2 }),
  )
  const save = useMutation(
    trpc.meetups.setMyStart.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.meetups.pathKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.profile.forMeetup.pathKey() }),
        ]),
    }),
  )

  const form = useForm({
    defaultValues: { townId: props.start?.townId ?? 0, maxMinutes: props.maxMinutes ?? 60 },
    validators: { onSubmit: startFields },
    onSubmit: async ({ value }) => {
      await save.mutateAsync({ meetupId: props.meetupId, ...value })
      setEditing(false)
    },
  })

  // Opening the form from "Prefer a form?" or "Change" puts the cursor in the town box.
  useEffect(() => {
    if (editing) townInput.current?.focus()
  }, [editing])

  // Back to what's saved, which the planner chat may have changed since this form mounted.
  const restore = () => {
    setTownText(props.start?.label ?? '')
    setShowSuggestions(false)
    form.reset({ townId: props.start?.townId ?? 0, maxMinutes: props.maxMinutes ?? 60 })
  }

  if (props.start && props.maxMinutes && !editing) {
    return (
      <div className="start-summary">
        <span className="start-summary__icon" aria-hidden="true">
          <MapPinIcon size={16} />
        </span>
        <span className="start-summary__text">
          From <strong>{props.start.label}</strong>, driving up to <strong>{formatMinutes(props.maxMinutes)}</strong>
        </span>
        {isSample ? (
          // Every drive time in the sample is worked out from these starts, so they stay put.
          <span className="muted small">Fixed in the sample, so the drive times add up</span>
        ) : (
          <button
            type="button"
            className="link"
            onClick={() => {
              restore()
              setEditing(true)
            }}
          >
            Change
          </button>
        )}
      </div>
    )
  }

  // The chat renders nothing until it loads; wait with it so the form doesn't flash open and fold.
  if (checkin.isPending && !editing) return null

  if (chatOn && !props.start && !editing) {
    return (
      <p className="start-fold small">
        <button
          type="button"
          className="link"
          onClick={() => {
            restore()
            setEditing(true)
          }}
        >
          Prefer a form?
        </button>{' '}
        <span className="muted">Set your start and longest drive here instead.</span>
      </p>
    )
  }

  return (
    <form
      className="start-form"
      aria-label="Your starting point"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <form.Field name="townId">
        {(field) => (
          <TownField
            inputRef={townInput}
            text={townText}
            towns={suggestions.data ?? []}
            query={query}
            open={showSuggestions && query.length >= 2}
            noMatch={showSuggestions && query.length >= 2 && suggestions.data?.length === 0}
            errors={field.state.meta.errors}
            onType={(text) => {
              setTownText(text)
              setShowSuggestions(true)
              field.handleChange(0)
            }}
            onOpen={() => setShowSuggestions(true)}
            onClose={() => setShowSuggestions(false)}
            onPick={(town) => {
              field.handleChange(town.id)
              setTownText(town.label)
              setShowSuggestions(false)
            }}
          />
        )}
      </form.Field>
      <form.Field name="maxMinutes">
        {(field) => (
          <div className="drive-field">
            <div className="drive-field__head">
              <label className="field-label" htmlFor="start-drive">
                Longest drive
              </label>
              <output className="pill-output" htmlFor="start-drive">
                {Number.isFinite(field.state.value) ? formatMinutes(field.state.value) : '–'}
              </output>
            </div>
            <div className="drive-presets" role="group" aria-label="Quick picks for longest drive">
              {DRIVE_PRESETS.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={field.state.value === m}
                  className={field.state.value === m ? 'pill-button pill-button--on' : 'pill-button'}
                  onClick={() => field.handleChange(m)}
                >
                  {formatMinutes(m)}
                </button>
              ))}
            </div>
            <input
              id="start-drive"
              type="range"
              min={DRIVE_LIMIT.min}
              max={DRIVE_LIMIT.max}
              step={5}
              value={field.state.value}
              aria-valuetext={Number.isFinite(field.state.value) ? formatMinutes(field.state.value) : undefined}
              aria-describedby="start-drive-hint"
              onBlur={field.handleBlur}
              onChange={(e) => field.handleChange(e.target.valueAsNumber)}
            />
            <span id="start-drive-hint" className="muted small">
              Tap a length, or drag for anything up to {formatMinutes(DRIVE_LIMIT.max)}. The group sees it with your
              town.
            </span>
            <FieldErrors errors={field.state.meta.errors} />
          </div>
        )}
      </form.Field>
      <div className="start-form__actions">
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(isSubmitting) => (
            <button type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Saving…' : props.start ? 'Update my start' : 'Save my start'}
            </button>
          )}
        </form.Subscribe>
        {editing ? (
          <button
            type="button"
            className="link"
            onClick={() => {
              restore()
              setEditing(false)
            }}
          >
            Cancel
          </button>
        ) : null}
        {save.error ? <span className="error">{save.error.message}</span> : null}
      </div>
    </form>
  )
}

type Town = { id: number; label: string }

/** The town box and its suggestions, an ARIA combobox: arrow keys move, Enter picks, Escape closes. */
function TownField({
  inputRef,
  text,
  towns,
  query,
  open,
  noMatch,
  errors,
  onType,
  onOpen,
  onClose,
  onPick,
}: {
  inputRef: RefObject<HTMLInputElement | null>
  text: string
  towns: readonly Town[]
  query: string
  open: boolean
  noMatch: boolean
  errors: unknown[]
  onType: (text: string) => void
  onOpen: () => void
  onClose: () => void
  onPick: (town: Town) => void
}) {
  const combobox = useCombobox({
    options: towns,
    open,
    optionKey: (town) => town.id,
    query,
    onOpen,
    onClose,
    onPick,
  })
  return (
    <div className="autocomplete">
      <label className="field-label" htmlFor="start-town">
        Your starting point
      </label>
      <div className="search-field">
        <MapPinIcon size={18} />
        <input
          ref={inputRef}
          id="start-town"
          value={text}
          autoComplete="off"
          placeholder="Start typing a town"
          {...combobox.inputProps}
          onChange={(e) => onType(e.target.value)}
          onBlur={() => setTimeout(onClose, 150)}
        />
      </div>
      {open && towns.length ? (
        <ul className="suggestions" aria-label="Matching towns" {...combobox.listProps}>
          {towns.map((town, i) => (
            <li key={town.id} {...combobox.optionProps(i)}>
              <span className="suggestions__icon" aria-hidden="true">
                <NavigationIcon size={15} />
              </span>
              {town.label}
            </li>
          ))}
        </ul>
      ) : null}
      {noMatch ? <span className="muted small">No towns match. Try the nearest larger town.</span> : null}
      <FieldErrors errors={errors} />
    </div>
  )
}
