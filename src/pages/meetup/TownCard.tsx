import { useId, useState, type ReactNode } from 'react'
import { CarIcon, CheckIcon, ChevronDownIcon, MapPinIcon } from '../../components/icons'
import { formatMinutes } from '../../lib/format'

export type Area = {
  id: string
  name: string
  isMidpoint: boolean
  longest: number
  average: number
  times: { name: string; isMe: boolean; minutes: number; maxMinutes: number }[]
}

/** One town with every member's drive to it. Used in the fairest list and on the result. */
export function TownCard(props: {
  area: Area
  title?: string
  listed?: boolean
  action?: ReactNode
  className?: string
  /** A line under the name, like a venue's kind and town. */
  subtitle?: ReactNode
  /** Shown between the header and the drive times, like a venue's address. */
  details?: ReactNode
  /** A short mark in place of the pin icon, like the venue's number on the map. */
  marker?: string
  /** On phones, keep each member's drive behind a button so a long list stays short. */
  foldTimes?: boolean
}) {
  const { area } = props
  const timesId = useId()
  const [timesOpen, setTimesOpen] = useState(false)
  const overCount = area.times.filter((t) => t.minutes > t.maxMinutes).length
  const classes = [
    'town-card',
    props.listed ? 'town-card--listed' : '',
    props.foldTimes ? 'town-card--fold' : '',
    props.foldTimes && timesOpen ? 'is-times-open' : '',
    props.className ?? '',
  ]
  return (
    <article className={classes.filter(Boolean).join(' ')}>
      {props.listed ? (
        <span className="town-card__badge" aria-hidden="true">
          <CheckIcon size={14} />
        </span>
      ) : null}
      <header className="town-card__head">
        {props.marker ? (
          <span className="town-card__pin town-card__pin--marker" aria-label={`Map pin ${props.marker}`}>
            {props.marker}
          </span>
        ) : (
          <span className="town-card__pin" aria-hidden="true">
            <MapPinIcon size={20} />
          </span>
        )}
        <div>
          <h3 className="town-card__name">
            {props.title ?? (area.isMidpoint ? 'The halfway point (no town nearby)' : area.name)}
          </h3>
          {props.subtitle ? <p className="town-card__sub">{props.subtitle}</p> : null}
          <p className="town-card__meta">
            <CarIcon size={14} />
            Longest {formatMinutes(area.longest)} • average {formatMinutes(area.average)}
          </p>
        </div>
      </header>
      {props.details}
      <p className="town-card__label">Member drive times</p>
      {props.foldTimes ? (
        <button
          type="button"
          className="town-card__times-toggle"
          aria-expanded={timesOpen}
          aria-controls={timesId}
          onClick={() => setTimesOpen((open) => !open)}
        >
          <span>
            Drive time for each member
            {overCount ? (
              <span className="town-card__times-over">
                {' '}
                · {overCount === 1 ? '1 over their limit' : `${overCount} over their limits`}
              </span>
            ) : null}
          </span>
          <ChevronDownIcon size={16} />
        </button>
      ) : null}
      <ul className="drive-chips" id={timesId}>
        {area.times.map((t) => {
          const over = t.minutes > t.maxMinutes
          return (
            <li key={t.name} className={over ? 'drive-chip drive-chip--over' : 'drive-chip'}>
              <span className="drive-chip__name">{t.isMe ? 'You' : t.name}</span>
              <span className="drive-chip__time">
                {formatMinutes(t.minutes)}
                {over ? <span className="sr-only">, over {formatMinutes(t.maxMinutes)}</span> : null}
              </span>
              {over ? (
                <span className="drive-chip__over" aria-hidden="true">
                  over {formatMinutes(t.maxMinutes)}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
      {props.action ? <div className="town-card__action">{props.action}</div> : null}
    </article>
  )
}
