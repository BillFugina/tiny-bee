import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type ReactNode } from 'react'
import { z } from 'zod'
import type { AppRouter } from '../../../server/routers/index.js'
import {
  shortlistNoteField,
  venueNameField,
  VENUE_KIND_LABEL,
  VENUE_KINDS,
  type VenueKind,
} from '../../../shared/schemas'
import { CheckIcon, PlusIcon, SearchIcon } from '../../components/icons'
import { useTRPC } from '../../lib/trpc'
import { FieldErrors } from './FieldErrors'
import { TownCard } from './TownCard'
import { useInvalidateMeetup } from './useInvalidateMeetup'

type Found = inferRouterOutputs<AppRouter>['venues']['search']['venues'][number]

/** Map details only last a day, and each search costs credits, so results are kept a while. */
const SEARCH_STALE_MS = 10 * 60_000

/**
 * Real places in the fairest towns, and a way to add one a member knows.
 * Everyone's private must-haves have already filtered what shows.
 */
export function VenueFinder({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const [kind, setKind] = useState<VenueKind | null>(null)
  const available = useQuery(trpc.venues.available.queryOptions())
  const shortlist = useQuery(trpc.shortlist.list.queryOptions({ meetupId }))
  const search = useQuery(
    trpc.venues.search.queryOptions(
      { meetupId, kind: kind ?? 'restaurant', averageWeight: 0 },
      { enabled: kind !== null && !!available.data?.search, staleTime: SEARCH_STALE_MS, retry: false },
    ),
  )

  const planning = shortlist.data?.phase === 'planning'
  const holdsTowns = shortlist.data?.kind === 'town'
  const full = !!shortlist.data && shortlist.data.items.length >= shortlist.data.max
  const listed = new Set(shortlist.data?.items.filter((i) => i.kind === 'venue').map((i) => i.label))

  const action = (v: Found) => {
    if (!planning) return null
    if (listed.has(`${v.name}, ${v.town}`)) {
      return (
        <span className="town-card__added">
          <CheckIcon size={16} />
          On the shortlist
        </span>
      )
    }
    if (holdsTowns) return <span className="muted small">The shortlist already holds towns.</span>
    if (full) return <span className="muted small">The shortlist is full.</span>
    return <AddVenue meetupId={meetupId} venueToken={v.token} />
  }

  let results: ReactNode = null
  if (!available.data) {
    // Still finding out whether search is on.
  } else if (!available.data.search) {
    results = (
      <p className="muted small">Venue search isn't switched on yet. You can still add a place you know below.</p>
    )
  } else if (kind === null) {
    results = <p className="muted small">Pick a kind of place to look for real venues in the fairest towns.</p>
  } else if (search.isPending) {
    results = <p className="muted">Looking for places…</p>
  } else if (!search.data) {
    results = <p className="error">{search.error?.message ?? "Couldn't search for places."}</p>
  } else if (search.data.ready < 2) {
    results = <p className="muted">Venues show up once two members have a starting point.</p>
  } else if (search.data.venues.length === 0) {
    results = (
      <p className="muted">
        Nothing turned up in {search.data.searchedAreas.join(', ')}. Try another kind, or add a place you know below.
      </p>
    )
  } else {
    results = (
      <>
        <p className="muted small">Looked in {search.data.searchedAreas.join(', ')}.</p>
        <ol className="town-list">
          {search.data.venues.map((v) => (
            <li key={v.placeId}>
              <TownCard
                area={{
                  id: v.placeId,
                  name: v.name,
                  isMidpoint: false,
                  longest: v.longest,
                  average: v.average,
                  times: v.times,
                }}
                listed={listed.has(`${v.name}, ${v.town}`)}
                subtitle={[v.category, v.town].filter(Boolean).join(' · ')}
                details={<VenueDetails address={v.address} suitsEveryone={v.suitsEveryone} fitsMe={v.fitsMe} />}
                action={action(v)}
              />
            </li>
          ))}
        </ol>
        {search.data.estimated ? (
          <p className="muted small">Drive times are rough estimates from distance right now.</p>
        ) : null}
      </>
    )
  }

  return (
    <section className="venues" aria-labelledby="venues-title">
      <div className="section-head">
        <div>
          <p className="kicker">One vote picks the place and the town</p>
          <h3 id="venues-title" className="section-title">
            Find a venue
          </h3>
        </div>
      </div>
      {available.data?.search ? (
        <div className="kind-chips" role="group" aria-label="Kind of place">
          {VENUE_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              className={kind === k ? 'pill-button pill-button--on' : 'pill-button'}
              onClick={() => setKind(k)}
            >
              {VENUE_KIND_LABEL[k]}
            </button>
          ))}
        </div>
      ) : null}
      {results}
      {planning && !holdsTowns ? <AddOwnVenue meetupId={meetupId} canLookUp={!!available.data?.search} /> : null}
      <p className="muted small">
        Places from <a href="https://www.geoapify.com/">Geoapify</a> with{' '}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> data.
      </p>
    </section>
  )
}

/** A venue's address and whether it suits the group. Never says whose need it misses. */
export function VenueDetails(props: {
  address: string | null
  suitsEveryone: boolean
  fitsMe: 'yes' | 'unknown' | 'no'
}) {
  return (
    <div className="venue-details">
      {props.address ? <p className="venue-details__address">{props.address}</p> : null}
      <p className="venue-details__fit">
        {props.suitsEveryone ? (
          <span className="pill pill--accent">Suits everyone's needs</span>
        ) : (
          <span className="pill">May not suit everyone</span>
        )}
        {props.fitsMe === 'no' ? <span className="pill pill--warn">Misses one of your needs</span> : null}
      </p>
    </div>
  )
}

const noteForm = z.object({ note: shortlistNoteField })

function AddVenue({ meetupId, venueToken }: { meetupId: string; venueToken: string }) {
  const trpc = useTRPC()
  const invalidate = useInvalidateMeetup()
  const [open, setOpen] = useState(false)
  const add = useMutation(trpc.venues.add.mutationOptions({ onSuccess: invalidate }))
  const form = useForm({
    defaultValues: { note: '' },
    validators: { onSubmit: noteForm },
    onSubmit: async ({ value }) => {
      await add.mutateAsync({ meetupId, venueToken, note: value.note || undefined })
      setOpen(false)
    },
  })

  if (!open) {
    return (
      <button type="button" className="button button--soft button--block" onClick={() => setOpen(true)}>
        <PlusIcon size={16} />
        Add to shortlist
      </button>
    )
  }
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <form.Field name="note">
        {(field) => (
          <label>
            Note for the group (optional)
            <input
              value={field.state.value}
              placeholder="Like a table on the patio"
              maxLength={200}
              onBlur={field.handleBlur}
              onChange={(e) => field.handleChange(e.target.value)}
            />
            <FieldErrors errors={field.state.meta.errors} />
          </label>
        )}
      </form.Field>
      <div className="row">
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(isSubmitting) => (
            <button type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Adding…' : 'Add'}
            </button>
          )}
        </form.Subscribe>
        <button type="button" className="link" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {add.error ? <span className="error">{add.error.message}</span> : null}
    </form>
  )
}

const ownForm = z.object({ name: venueNameField, townId: z.string().min(1, 'Pick a town') })

/** A place a member knows: looked up on the map when that's on, or added by name in a fair town. */
function AddOwnVenue({ meetupId, canLookUp }: { meetupId: string; canLookUp: boolean }) {
  const trpc = useTRPC()
  const invalidate = useInvalidateMeetup()
  const [open, setOpen] = useState(false)
  const [lookup, setLookup] = useState<{ name: string; townId: number } | null>(null)
  const fair = useQuery(trpc.meetups.fairAreas.queryOptions({ meetupId, averageWeight: 0 }))
  const towns = (fair.data ? [...fair.data.areas, ...fair.data.closestMisses] : []).filter((a) => !a.isMidpoint)
  const found = useQuery(
    trpc.venues.find.queryOptions(
      { meetupId, name: lookup?.name ?? '', townId: lookup?.townId ?? 1 },
      { enabled: lookup !== null, staleTime: SEARCH_STALE_MS, retry: false },
    ),
  )
  const addOwn = useMutation(
    trpc.venues.addOwn.mutationOptions({
      onSuccess: async () => {
        await invalidate()
        setOpen(false)
        setLookup(null)
        form.reset()
      },
    }),
  )
  const add = useMutation(
    trpc.venues.add.mutationOptions({
      onSuccess: async () => {
        await invalidate()
        setOpen(false)
        setLookup(null)
        form.reset()
      },
    }),
  )
  const form = useForm({
    defaultValues: { name: '', townId: '' },
    validators: { onSubmit: ownForm },
    onSubmit: ({ value }) => {
      const townId = Number(value.townId)
      const name = value.name.trim()
      if (canLookUp && name.length >= 3) setLookup({ name, townId })
      else addOwn.mutate({ meetupId, name, townId })
    },
  })

  if (!open) {
    return (
      <button type="button" className="ghost-button" onClick={() => setOpen(true)}>
        <PlusIcon size={16} />
        Add a place you know
      </button>
    )
  }
  return (
    <div className="card add-own">
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault()
          void form.handleSubmit()
        }}
      >
        <form.Field name="name">
          {(field) => (
            <label>
              Place name
              <input
                value={field.state.value}
                maxLength={120}
                placeholder="Like Blue Plate Diner"
                onBlur={field.handleBlur}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  setLookup(null)
                }}
              />
              <FieldErrors errors={field.state.meta.errors} />
            </label>
          )}
        </form.Field>
        <form.Field name="townId">
          {(field) => (
            <label>
              Town
              <select
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => {
                  field.handleChange(e.target.value)
                  setLookup(null)
                }}
              >
                <option value="">Pick one of the fairest towns</option>
                {towns.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <FieldErrors errors={field.state.meta.errors} />
            </label>
          )}
        </form.Field>
        <div className="row">
          <button type="submit" disabled={addOwn.isPending}>
            {canLookUp ? (
              <>
                <SearchIcon size={16} />
                Look it up
              </>
            ) : (
              'Add'
            )}
          </button>
          <button type="button" className="link" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      </form>
      {lookup ? (
        found.isPending ? (
          <p className="muted">Looking…</p>
        ) : (
          <div className="add-own__found">
            {found.data?.length ? (
              <ul className="add-own__list">
                {found.data.map((v) => (
                  <li key={v.token} className="add-own__item">
                    <span>
                      <strong>{v.name}</strong>
                      <span className="muted small">
                        {[v.category, v.address ?? v.town].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="button--soft"
                      disabled={add.isPending}
                      onClick={() => add.mutate({ meetupId, venueToken: v.token })}
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">{found.error ? found.error.message : "The map doesn't know that one."}</p>
            )}
            <button
              type="button"
              className="link"
              disabled={addOwn.isPending}
              onClick={() => addOwn.mutate({ meetupId, name: lookup.name, townId: lookup.townId })}
            >
              Add “{lookup.name}” as you typed it
            </button>
            <p className="muted small">
              A place added by name has no map details, so it may show as not suiting everyone.
            </p>
          </div>
        )
      ) : null}
      {addOwn.error ? <span className="error">{addOwn.error.message}</span> : null}
      {add.error ? <span className="error">{add.error.message}</span> : null}
    </div>
  )
}
