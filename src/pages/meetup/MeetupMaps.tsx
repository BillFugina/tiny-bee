import { useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState } from 'react'
import type { AppRouter } from '../../../server/routers/index.js'
import { MeetupMap, PERSON_COLORS, type MapArea, type MapPin } from '../../components/MeetupMap'
import { formatMinutes } from '../../lib/format'
import { pinLetter } from '../../lib/mapGroups'
import { useIsSample } from '../../lib/sample'
import { useTRPC } from '../../lib/trpc'

type ShortlistItem = inferRouterOutputs<AppRouter>['shortlist']['list']['items'][number]

/** Drive areas are drawn fresh and, like Google's other content, held only while on screen. */
const PEOPLE_STALE_MS = 30 * 60_000

/** Whether this app shows Google maps. Venue cards show their pin letter only when it does. */
export function useMapsOn() {
  const trpc = useTRPC()
  const config = useQuery(trpc.maps.config.queryOptions(undefined, { staleTime: Infinity }))
  return !!config.data
}

/** Scrolls to a card on the page and flashes it, so a tap on a pin shows its card. */
export function showCard(elementId: string) {
  const el = document.getElementById(elementId)
  if (!el) return
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
  el.classList.remove('is-flash')
  // Restart the animation if it's already running.
  void el.offsetWidth
  el.classList.add('is-flash')
  window.setTimeout(() => el.classList.remove('is-flash'), 1800)
}

export type MapVenue = {
  placeId: string
  name: string
  /** "Name, Town", as a shortlisted venue is labelled. */
  label: string
  lat: number
  lng: number
  listed: boolean
}
export type MapTown = { id: string; name: string; lat: number; lng: number }

/**
 * The fair towns and venues map: where everyone starts, how far each can
 * drive, the fair towns between them, and the venues found there.
 */
export function DiscoveryMap(props: {
  meetupId: string
  towns: MapTown[]
  /** Search results, numbered in list order. */
  venues: MapVenue[]
  /** Shortlisted venues, pinned on their own when they aren't among the search results. */
  shortlist: ShortlistItem[]
}) {
  const trpc = useTRPC()
  const on = useMapsOn()
  const isSample = useIsSample()
  const [showAreas, setShowAreas] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const people = useQuery(
    trpc.maps.people.queryOptions(
      { meetupId: props.meetupId },
      { enabled: on, staleTime: PEOPLE_STALE_MS, gcTime: 0, refetchOnWindowFocus: false, retry: false },
    ),
  )
  if (!on) return null

  const everyone = people.data?.people ?? []
  const color = (i: number) => PERSON_COLORS[i % PERSON_COLORS.length]!
  const pins: MapPin[] = [
    ...everyone.map((p, i) => ({
      id: `person:${i}`,
      lat: p.lat,
      lng: p.lng,
      kind: 'person' as const,
      title: `${p.isMe ? 'You' : p.name} start in ${p.town}`,
      color: color(i),
    })),
    ...props.towns.map((t) => ({
      id: `town:${t.id}`,
      lat: t.lat,
      lng: t.lng,
      kind: 'town' as const,
      title: `Fair town: ${t.name}`,
    })),
    ...props.venues.map((v, i) => ({
      id: `venue:${v.placeId}`,
      lat: v.lat,
      lng: v.lng,
      kind: v.listed ? ('listed' as const) : ('venue' as const),
      text: pinLetter(i),
      title: v.listed ? `${i + 1}. ${v.name} (on the shortlist)` : `${i + 1}. ${v.name}`,
    })),
    ...props.shortlist
      .filter((item) => item.venue && !props.venues.some((v) => v.label === item.label))
      .map((item) => ({
        id: `listed:${item.id}`,
        lat: item.lat,
        lng: item.lng,
        kind: 'listed' as const,
        text: '✓',
        title: `${item.venue?.name ?? item.label} (on the shortlist)`,
      })),
  ]
  const areas: MapArea[] = everyone.flatMap((p, i) =>
    p.area ? [{ id: `area:${i}`, color: color(i), area: p.area }] : [],
  )
  const reach = people.data?.reach

  return (
    <div className="map-block">
      <MeetupMap
        pins={pins}
        areas={areas}
        showAreas={showAreas}
        selectedId={selected}
        label="Map of everyone's starting towns, the fair towns between them and the venues found there"
        onSelect={(id) => {
          setSelected(id)
          if (id.startsWith('venue:')) showCard(`venue-${id.slice('venue:'.length)}`)
          else if (id.startsWith('listed:')) showCard(`shortlist-item-${id.slice('listed:'.length)}`)
        }}
      />
      <div className="map-legend">
        {areas.length ? (
          <label className="map-legend__toggle">
            <input type="checkbox" checked={showAreas} onChange={(e) => setShowAreas(e.target.checked)} />
            Shade how far each person can drive
          </label>
        ) : null}
        {everyone.length ? (
          <ul className="map-legend__people">
            {everyone.map((p, i) => (
              <li key={i}>
                <span className="map-legend__swatch" style={{ background: color(i) }} aria-hidden="true" />
                <span>
                  <strong>{p.isMe ? 'You' : p.name}</strong> · {p.town} · up to {formatMinutes(p.maxMinutes)}
                  {reach && p.shownMinutes < p.maxMinutes ? ` (map shades ${formatMinutes(p.shownMinutes)})` : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="muted small">
          {areas.length && showAreas
            ? 'The fair towns sit where the shaded areas overlap. Each area starts from that person’s town. '
            : ''}
          {areas.length && showAreas && isSample
            ? 'In the sample the areas are rough circles; real meetups follow the roads. '
            : ''}
          Each house is a person’s town, in their color. Letters match the venue list; tap a pin to jump to its card. A
          dark pin with a count holds places too close together to show apart; tap it to zoom in.
          {people.data?.failed ? ' Some drive areas couldn’t be drawn just now.' : ''}
          {reach?.source === 'geoapify' ? (
            <>
              {' '}
              Drive areas from <a href="https://www.geoapify.com/">Geoapify</a> with{' '}
              <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> data.
            </>
          ) : null}
        </p>
      </div>
    </div>
  )
}

/** The ballot's places, read only: tap a pin to see which one it is. */
export function BallotMap({ items }: { items: ShortlistItem[] }) {
  const on = useMapsOn()
  const [selected, setSelected] = useState<string | null>(null)
  if (!on || items.length === 0) return null
  const pins: MapPin[] = items.map((item) => ({
    id: item.id,
    lat: item.lat,
    lng: item.lng,
    kind: 'listed',
    title: item.venue?.name ?? item.label,
  }))
  const picked = items.find((i) => i.id === selected)
  return (
    <div className="map-block">
      <MeetupMap pins={pins} selectedId={selected} onSelect={setSelected} label="Map of the places on the ballot" />
      <div className="map-legend" aria-live="polite">
        {picked ? (
          <p className="map-legend__picked">
            <strong>{picked.venue?.name ?? picked.label}</strong>
            {picked.venue ? (
              <span className="muted small">
                {[picked.venue.category, picked.venue.address ?? picked.venue.town].filter(Boolean).join(' · ')}
              </span>
            ) : null}
          </p>
        ) : (
          <p className="muted small">
            Tap a pin to see which place it is. A dark pin with a count holds places too close together to show apart;
            tap it to zoom in.
          </p>
        )}
      </div>
    </div>
  )
}

/** The winning place. */
export function WinnerMap({ item }: { item: ShortlistItem }) {
  return (
    <MeetupMap
      className="meetup-map--small"
      pins={[
        { id: item.id, lat: item.lat, lng: item.lng, kind: 'winner', text: '★', title: item.venue?.name ?? item.label },
      ]}
      label={`Map showing ${item.venue?.name ?? item.label}`}
    />
  )
}
