import { useForm } from '@tanstack/react-form'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type ReactNode } from 'react'
import { z } from 'zod'
import type { AppRouter } from '../../../server/routers/index.js'
import {
  shortlistNoteField,
  venueNameField,
  VENUE_KIND_LABEL,
  VENUE_KINDS,
  VENUE_PAGE,
  VENUES_MAX,
  type VenueKind,
} from '../../../shared/schemas'
import { CheckIcon, ClockIcon, MapPinIcon, PlusIcon, SearchIcon } from '../../components/icons'
import { useIsSample } from '../../lib/sample'
import { useTRPC } from '../../lib/trpc'
import { pinLetter } from '../../lib/mapGroups'
import { usePhoneLayout } from '../../lib/usePhoneLayout'
import { nextVenueStep, PHONE_VENUE_STEP, venuesOnScreen } from '../../lib/venuePaging'
import { FieldErrors } from './FieldErrors'
import { DiscoveryMap, useMapsOn } from './MeetupMaps'
import { TownCard } from './TownCard'
import { useInvalidateMeetup } from './useInvalidateMeetup'
import { useVenueRatings, VenueRating } from './VenueRating'

type Found = inferRouterOutputs<AppRouter>['venues']['search']['venues'][number]

/** Map details only last a day, and each search costs credits, so results are kept a while. */
const SEARCH_STALE_MS = 10 * 60_000

type Town = { id: string; name: string; lat: number; lng: number }

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]) {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * The venues the group votes on: real places in the fair towns the Favor
 * choice picks, and places members add. Everyone's private must-haves have
 * already filtered what shows.
 */
export function VenueFinder(props: {
  meetupId: string
  averageWeight: number
  fairTowns: Town[]
  /** No town fits everyone's drive limit, so these are the closest misses. */
  overLimit: boolean
}) {
  const { meetupId, averageWeight } = props
  const trpc = useTRPC()
  const isSample = useIsSample()
  const mapsOn = useMapsOn()
  const [kind, setKind] = useState<VenueKind>('restaurant')
  const [shown, setShown] = useState<{ key: string; limit: number }>({ key: '', limit: VENUE_PAGE })
  // A new kind or ranking starts again from one page.
  const searchKey = `${kind}:${averageWeight}`
  const limit = shown.key === searchKey ? shown.limit : VENUE_PAGE
  const available = useQuery(trpc.venues.available.queryOptions())
  const shortlist = useQuery(trpc.shortlist.list.queryOptions({ meetupId }))
  const search = useQuery(
    trpc.venues.search.queryOptions(
      { meetupId, kind, averageWeight, limit },
      {
        enabled: !!available.data?.search,
        staleTime: SEARCH_STALE_MS,
        retry: false,
        placeholderData: keepPreviousData,
      },
    ),
  )

  // A phone shows a few venues at a time, so the list stays short.
  const phone = usePhoneLayout()
  const [revealed, setRevealed] = useState<{ key: string; count: number }>({ key: '', count: PHONE_VENUE_STEP })
  const revealedCount = revealed.key === searchKey ? revealed.count : PHONE_VENUE_STEP
  const loaded = search.data?.venues ?? []
  const onScreen = loaded.slice(0, venuesOnScreen(loaded.length, revealedCount, phone))
  const nextStep = nextVenueStep({
    loaded: loaded.length,
    revealed: revealedCount,
    phone,
    canLoadMore: !!search.data?.more && limit < VENUES_MAX,
  })
  const showMore = () => {
    setRevealed({ key: searchKey, count: Math.max(revealedCount, onScreen.length) + PHONE_VENUE_STEP })
    if (nextStep === 'load') setShown({ key: searchKey, limit: limit + VENUE_PAGE })
  }

  const ratings = useVenueRatings(meetupId, search.data?.venues.map((v) => v.token) ?? [])

  const planning = shortlist.data?.phase === 'planning'
  const holdsTowns = shortlist.data?.kind === 'town'
  const full = !!shortlist.data && shortlist.data.items.length >= shortlist.data.max
  const listed = new Set(shortlist.data?.items.filter((i) => i.kind === 'venue').map((i) => i.label))

  const action = (v: Found) => {
    if (!planning) return null
    if (v.onShortlist || listed.has(`${v.name}, ${v.town}`)) {
      return (
        <span className="town-card__added">
          <CheckIcon size={16} />
          On the shortlist
        </span>
      )
    }
    if (holdsTowns) return <span className="muted small">This meetup's shortlist already holds towns.</span>
    if (full) return <span className="muted small">The shortlist is full.</span>
    return <AddVenue meetupId={meetupId} venueToken={v.token} />
  }

  const searched = search.data
    ? { names: search.data.searchedAreas, halfway: search.data.nearHalfway }
    : { names: props.fairTowns.map((t) => t.name), halfway: false }
  const places = [...searched.names, ...(searched.halfway ? ['near the halfway point'] : [])]
  const where = places.length ? (
    <p className="venues__where">
      <MapPinIcon size={16} />
      <span>
        Looking in {joinNames(places)}
        {props.overLimit ? ", the closest any town gets to everyone's drive limit" : ''}.
      </span>
    </p>
  ) : null

  let results: ReactNode = null
  if (!available.data) {
    // Still finding out whether search is on.
  } else if (!available.data.search) {
    results = (
      <p className="muted small">Venue search isn't switched on yet. You can still add a place you know below.</p>
    )
  } else if (search.isPending) {
    results = <p className="muted">Looking for places…</p>
  } else if (!search.data) {
    results = <p className="error">{search.error?.message ?? "Couldn't search for places."}</p>
  } else if (search.data.venues.length === 0) {
    results = <p className="muted">Nothing turned up. Try another kind, or add a place you know below.</p>
  } else {
    results = (
      <>
        <ol className={`town-list${search.isPlaceholderData ? ' is-stale' : ''}`}>
          {onScreen.map((v, i) => (
            <li key={v.placeId} id={`venue-${v.placeId}`}>
              <TownCard
                marker={mapsOn ? pinLetter(i) : undefined}
                area={{
                  id: v.placeId,
                  name: v.name,
                  isMidpoint: false,
                  longest: v.longest,
                  average: v.average,
                  times: v.times,
                }}
                listed={v.onShortlist || listed.has(`${v.name}, ${v.town}`)}
                foldTimes
                subtitle={[v.category, v.town].filter(Boolean).join(' · ')}
                details={
                  <VenueDetails
                    rating={<VenueRating rating={ratings[v.placeId]} />}
                    address={v.address}
                    hours={v.hours}
                    website={v.website}
                    features={v.features}
                    suitsEveryone={v.suitsEveryone}
                    fitsMe={v.fitsMe}
                  />
                }
                action={action(v)}
              />
            </li>
          ))}
        </ol>
        {nextStep !== 'none' ? (
          <button
            type="button"
            className="button button--soft button--block venues__more"
            disabled={search.isPlaceholderData}
            onClick={showMore}
          >
            {search.isPlaceholderData ? 'Loading more…' : 'Show more places'}
          </button>
        ) : null}
        {search.data.estimated ? (
          <p className="muted small">Venue drive times are rough estimates from distance right now.</p>
        ) : null}
      </>
    )
  }

  return (
    <div className="venues">
      {where}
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
      <DiscoveryMap
        meetupId={meetupId}
        towns={props.fairTowns}
        venues={onScreen.map((v) => ({
          placeId: v.placeId,
          name: v.name,
          label: `${v.name}, ${v.town}`,
          lat: v.lat,
          lng: v.lng,
          listed: v.onShortlist || listed.has(`${v.name}, ${v.town}`),
        }))}
        shortlist={shortlist.data?.items ?? []}
      />
      {results}
      {planning && !holdsTowns ? (
        <AddOwnVenue meetupId={meetupId} towns={props.fairTowns} canLookUp={!!available.data?.search} />
      ) : null}
      {isSample ? (
        <p className="muted small">The places in this sample are made up.</p>
      ) : (
        <p className="muted small">
          Places from <a href="https://www.geoapify.com/">Geoapify</a> with{' '}
          <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> data.
          {available.data?.ratings
            ? ' Descriptions, stars and prices from Google Maps.'
            : " Ratings and prices aren't in this data."}
        </p>
      )}
    </div>
  )
}

/** A venue's details and whether it suits the group. Never says whose need it misses. */
export function VenueDetails(props: {
  rating?: ReactNode
  address: string | null
  hours?: string | null
  website?: string | null
  features?: string[]
  suitsEveryone: boolean
  fitsMe: 'yes' | 'unknown' | 'no'
}) {
  return (
    <div className="venue-details">
      {props.rating}
      {props.address ? <p className="venue-details__address">{props.address}</p> : null}
      {props.hours ? (
        <p className="venue-details__line">
          <ClockIcon size={14} />
          <span>{props.hours}</span>
        </p>
      ) : null}
      {props.website ? (
        <p className="venue-details__line">
          <a href={props.website} target="_blank" rel="noopener noreferrer nofollow">
            Website
          </a>
        </p>
      ) : null}
      <p className="venue-details__fit">
        {props.suitsEveryone ? (
          <span className="pill pill--accent">Suits everyone's needs</span>
        ) : (
          <span className="pill">May not suit everyone</span>
        )}
        {props.fitsMe === 'no' ? <span className="pill pill--warn">Misses one of your needs</span> : null}
        {props.features?.map((f) => (
          <span key={f} className="pill pill--quiet">
            {f}
          </span>
        ))}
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
function AddOwnVenue({ meetupId, towns, canLookUp }: { meetupId: string; towns: Town[]; canLookUp: boolean }) {
  const trpc = useTRPC()
  const invalidate = useInvalidateMeetup()
  const [open, setOpen] = useState(false)
  const [lookup, setLookup] = useState<{ name: string; townId: number } | null>(null)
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
