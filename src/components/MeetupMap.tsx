import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { ReachArea } from '../../server/maps/reach.js'
import { loadGoogleMaps, onMapsAuthFailure } from '../lib/googleMaps'
import { groupPins } from '../lib/mapGroups'
import { useTheme } from '../lib/theme'
import { useTRPC } from '../lib/trpc'

/**
 * person: a member's starting town. town: a fair town being searched.
 * venue: a search result. listed: on the shortlist. winner: the picked place.
 * group: several places too close together to show apart, with their count.
 */
export type PinKind = 'person' | 'town' | 'venue' | 'listed' | 'winner' | 'group'

export type MapPin = {
  id: string
  lat: number
  lng: number
  kind: PinKind
  /** A character or two shown on the pin, like a letter or a count. */
  text?: string
  /** Shown on hover and read out, like "Blue Plate Diner". */
  title: string
  /** For person pins: the member's color, matching their area. */
  color?: string
}

export type MapArea = { id: string; color: string; area: ReachArea }

/** Colors for members' pins and areas. Each reads on light and dark maps. */
export const PERSON_COLORS = ['#2563eb', '#db2777', '#059669', '#7c3aed', '#ea580c', '#0891b2', '#65a30d', '#c026d3']

const KIND_STYLE: Record<PinKind, { fill: string; stroke: string; ink: string; scale: number; z: number }> = {
  town: { fill: '#ffffff', stroke: '#57534e', ink: '#1c1409', scale: 6, z: 1 },
  person: { fill: '#2563eb', stroke: '#ffffff', ink: '#ffffff', scale: 10, z: 2 },
  venue: { fill: '#f59e0b', stroke: '#1c1409', ink: '#1c1409', scale: 11, z: 3 },
  listed: { fill: '#b45309', stroke: '#ffffff', ink: '#ffffff', scale: 12, z: 4 },
  winner: { fill: '#b45309', stroke: '#ffffff', ink: '#ffffff', scale: 15, z: 5 },
  group: { fill: '#1c1409', stroke: '#f59e0b', ink: '#ffffff', scale: 14, z: 3.5 },
}

/** Zooming in closer than this on a fit shows only a block or two. */
const MAX_FIT_ZOOM = 15
const SINGLE_PIN_ZOOM = 14
/** Past this zoom, places still sharing a pin sit at the same spot. */
const MAX_GROUP_ZOOM = 18
const GROUP_PREFIX = 'group:'
const GROUP_JOIN = '|'
/**
 * A house, about 20 units across and centred on the town, for people's pins,
 * so a person never reads as a venue. At scale 1 it's as big as a venue pin.
 */
const HOUSE_PATH = 'M 0,-10 L 10,-1 L 7,-1 L 7,9 L -7,9 L -7,-1 L -10,-1 Z'

/**
 * A Google map of pins and shaded areas. Shows nothing when this deployment
 * has no browser map key, so every page works the same without one. The
 * venue cards elsewhere on the page carry everything the map shows, so the
 * map is a view onto them, not the only way in.
 */
export function MeetupMap(props: {
  pins: MapPin[]
  areas?: MapArea[]
  showAreas?: boolean
  selectedId?: string | null
  onSelect?: (id: string) => void
  /** What the map shows, for screen readers. */
  label: string
  className?: string
}) {
  const trpc = useTRPC()
  const config = useQuery(trpc.maps.config.queryOptions(undefined, { staleTime: Infinity }))
  const theme = useTheme()
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<{
    map: google.maps.Map
    pins: google.maps.Data
    areas: google.maps.Data
    core: google.maps.CoreLibrary
  } | null>(null)
  const [ready, setReady] = useState(0)
  const [failed, setFailed] = useState(false)
  const onSelect = useRef(props.onSelect)
  useEffect(() => {
    onSelect.current = props.onSelect
  })
  const fitted = useRef('')

  const key = config.data?.key
  const mapId = config.data?.mapId ?? null

  useEffect(() => onMapsAuthFailure(() => setFailed(true)), [])

  // The map itself. A new theme makes a new map, since Google sets the color scheme only at creation.
  useEffect(() => {
    if (!key || !container.current) return
    let cancelled = false
    const el = container.current
    void (async () => {
      try {
        await loadGoogleMaps(key)
        const [{ Map, Data }, core] = (await Promise.all([
          google.maps.importLibrary('maps'),
          google.maps.importLibrary('core'),
        ])) as [google.maps.MapsLibrary, google.maps.CoreLibrary]
        if (cancelled) return
        const dark = theme === 'dark'
        const instance = new Map(el, {
          center: { lat: 39.5, lng: -98.35 },
          zoom: 4,
          clickableIcons: false,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: true,
          gestureHandling: 'cooperative',
          ...(mapId
            ? { mapId, colorScheme: dark ? 'DARK' : 'LIGHT' }
            : { styles: dark ? DARK_STYLES : undefined, backgroundColor: dark ? '#1f1b16' : undefined }),
        })
        const areas = new Data({ map: instance })
        const pins = new Data({ map: instance })
        pins.addListener('click', (e: google.maps.Data.MouseEvent) => {
          const id = e.feature.getId()
          if (typeof id === 'string' && !id.startsWith(GROUP_PREFIX)) onSelect.current?.(id)
        })
        map.current = { map: instance, pins, areas, core }
        fitted.current = ''
        setReady((n) => n + 1)
      } catch (error) {
        console.error('[maps] the map did not load:', error)
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
      map.current = null
    }
  }, [key, mapId, theme])

  const pinsKey = JSON.stringify(props.pins)
  const areasKey = JSON.stringify(props.showAreas === false ? [] : (props.areas ?? []))
  const selectedId = props.selectedId ?? null

  // Pins, regrouped whenever the zoom changes, and refit only when the set of places changes.
  useEffect(() => {
    const m = map.current
    if (!m) return
    const pins: MapPin[] = JSON.parse(pinsKey)

    const draw = () => {
      const zoom = m.map.getZoom() ?? 4
      m.pins.forEach((f) => m.pins.remove(f))
      for (const group of groupPins(pins, zoom)) {
        const [first] = group
        if (group.length === 1) {
          m.pins.add({ id: first!.id, geometry: { lat: first!.lat, lng: first!.lng }, properties: { pin: first } })
          continue
        }
        // Places too close to tell apart at this zoom share one pin with their count.
        const lat = group.reduce((sum, p) => sum + p.lat, 0) / group.length
        const lng = group.reduce((sum, p) => sum + p.lng, 0) / group.length
        const pin: MapPin = {
          id: `${GROUP_PREFIX}${group.map((p) => p.id).join(GROUP_JOIN)}`,
          lat,
          lng,
          kind: 'group',
          text: String(group.length),
          title: `${group.length} places here: ${group.map((p) => p.title).join(', ')}. Tap to zoom in.`,
        }
        m.pins.add({ id: pin.id, geometry: { lat, lng }, properties: { pin, members: group } })
      }
    }

    m.pins.setStyle((feature) => {
      const pin = feature.getProperty('pin') as MapPin
      const members = (feature.getProperty('members') as MapPin[] | undefined) ?? null
      const look = KIND_STYLE[pin.kind]
      const selected = members ? members.some((p) => p.id === selectedId) : pin.id === selectedId
      const scale = look.scale + (selected ? 3 : 0)
      return {
        title: pin.title,
        zIndex: selected ? 10 : look.z,
        icon: {
          path: pin.kind === 'person' ? HOUSE_PATH : m.core.SymbolPath.CIRCLE,
          scale: pin.kind === 'person' ? scale / 10 : scale,
          fillColor: pin.kind === 'person' && pin.color ? pin.color : look.fill,
          fillOpacity: 1,
          strokeColor: selected && pin.kind !== 'group' ? '#1c1409' : look.stroke,
          strokeWeight: pin.kind === 'group' ? 3 : selected ? 3 : 2,
        },
        label: pin.text
          ? { text: pin.text, color: look.ink, fontSize: pin.kind === 'winner' ? '15px' : '12px', fontWeight: '700' }
          : undefined,
      }
    })

    draw()
    const onZoom = m.map.addListener('zoom_changed', draw)
    const onGroupClick = m.pins.addListener('click', (e: google.maps.Data.MouseEvent) => {
      const members = e.feature.getProperty('members') as MapPin[] | undefined
      if (!members) return
      const bounds = new m.core.LatLngBounds()
      for (const p of members) bounds.extend({ lat: p.lat, lng: p.lng })
      const zoom = m.map.getZoom() ?? 4
      // Places at the very same spot never come apart, so past street level pick the first.
      if (zoom >= MAX_GROUP_ZOOM) {
        onSelect.current?.(members[0]!.id)
        return
      }
      m.map.fitBounds(bounds, 60)
      m.core.event.addListenerOnce(m.map, 'idle', () => {
        const after = m.map.getZoom()
        if (after !== undefined && after <= zoom) m.map.setZoom(Math.min(zoom + 2, MAX_GROUP_ZOOM))
      })
    })

    const placesKey = pins.map((p) => `${p.id}@${p.lat},${p.lng}`).join('|')
    if (pins.length > 0 && fitted.current !== placesKey) {
      fitted.current = placesKey
      if (pins.length === 1) {
        m.map.setCenter({ lat: pins[0]!.lat, lng: pins[0]!.lng })
        m.map.setZoom(SINGLE_PIN_ZOOM)
      } else {
        const bounds = new m.core.LatLngBounds()
        for (const p of pins) bounds.extend({ lat: p.lat, lng: p.lng })
        m.map.fitBounds(bounds, 40)
        m.core.event.addListenerOnce(m.map, 'idle', () => {
          const zoom = m.map.getZoom()
          if (zoom !== undefined && zoom > MAX_FIT_ZOOM) m.map.setZoom(MAX_FIT_ZOOM)
        })
      }
    }
    return () => {
      onZoom.remove()
      onGroupClick.remove()
    }
  }, [ready, pinsKey, selectedId])

  // Shaded areas, under the pins.
  useEffect(() => {
    const m = map.current
    if (!m) return
    m.areas.forEach((f) => m.areas.remove(f))
    const areas: MapArea[] = JSON.parse(areasKey)
    for (const a of areas) {
      m.areas.addGeoJson({ type: 'Feature', id: a.id, geometry: a.area, properties: { color: a.color } })
    }
    m.areas.setStyle((feature) => {
      const color = feature.getProperty('color') as string
      return {
        fillColor: color,
        fillOpacity: 0.12,
        strokeColor: color,
        strokeOpacity: 0.7,
        strokeWeight: 1.5,
        clickable: false,
      }
    })
  }, [ready, areasKey])

  if (!key) return null
  if (failed) return <p className="muted small meetup-map__off">The map couldn't load just now.</p>
  return (
    <div
      key={theme}
      ref={container}
      className={`meetup-map ${props.className ?? ''}`.trim()}
      role="region"
      aria-label={props.label}
    />
  )
}

/** Google's dark look, for maps without a Map ID. */
const DARK_STYLES: google.maps.MapTypeStyle[] = [
  { elementType: 'geometry', stylers: [{ color: '#242018' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#a8a29e' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#1c1409' }] },
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#57534e' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#3a342b' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#1c1409' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#57493a' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#14202b' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#57534e' }] },
]
