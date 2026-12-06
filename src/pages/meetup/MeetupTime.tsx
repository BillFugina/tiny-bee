import { useMutation, useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState } from 'react'
import { DEFAULT_MEETUP_MINUTES, MEETUP_LENGTHS } from '../../../shared/schemas'
import { fromWallClock, wallClock } from '../../../shared/zonedTime'
import type { AppRouter } from '../../../server/routers/index.js'
import { CalendarIcon, ClockIcon } from '../../components/icons'
import { useIsSample } from '../../lib/sample'
import { useTRPC } from '../../lib/trpc'
import { useInvalidateMeetup } from './useInvalidateMeetup'

type Status = inferRouterOutputs<AppRouter>['vote']['status']
type When = NonNullable<Status['when']>

/**
 * When the group meets. The organizer sets it, any time; everyone sees it. Once
 * the vote has a winner too, everyone can add the meetup to their calendar, and
 * each member is emailed the invite.
 */
export function MeetupTime({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const status = useQuery(trpc.vote.status.queryOptions({ meetupId }))
  const [editing, setEditing] = useState(false)
  if (!status.data) return null
  const s = status.data
  const decided = s.phase === 'decided' && !!s.result?.winner
  // Members see nothing until there's a time to show, except on the result.
  if (!s.when && !s.canSetTime && !decided) return null

  return (
    <section className="card when-card" aria-labelledby="when-title">
      <div className="row spread wrap">
        <h3 id="when-title" className="when-card__title">
          <CalendarIcon size={18} />
          When you meet
        </h3>
        {s.when && s.canSetTime && !editing ? (
          <button type="button" className="ghost-button" onClick={() => setEditing(true)}>
            Change
          </button>
        ) : null}
      </div>
      {s.when && !editing ? <p className="when-card__time">{describeWhen(s.when)}</p> : null}
      {s.canSetTime && (editing || !s.when) ? (
        <TimeForm
          meetupId={meetupId}
          when={s.when}
          decided={decided}
          onDone={() => setEditing(false)}
          onCancel={s.when ? () => setEditing(false) : undefined}
        />
      ) : null}
      {!s.when && !s.canSetTime ? (
        <p className="muted small">Once the organizer sets a time, you'll get a calendar invite by email.</p>
      ) : null}
      {decided && s.when ? <AddToCalendar meetupId={meetupId} /> : null}
    </section>
  )
}

function TimeForm(props: {
  meetupId: string
  when: When | null
  decided: boolean
  onDone: () => void
  onCancel?: (() => void) | undefined
}) {
  const trpc = useTRPC()
  const invalidate = useInvalidateMeetup()
  const save = useMutation(
    trpc.calendar.setTime.mutationOptions({
      onSuccess: async () => {
        await invalidate()
        props.onDone()
      },
    }),
  )
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  // A time already set stays in the meetup's own zone, even when the organizer
  // edits it from somewhere else; a new one is in the organizer's zone.
  const timeZone = props.when?.timeZone ?? browserZone
  const shown = props.when ? wallClock(new Date(props.when.startsAt), timeZone) : null
  const [date, setDate] = useState(shown?.date ?? '')
  const [time, setTime] = useState(shown?.time ?? '19:00')
  const [length, setLength] = useState(props.when?.durationMinutes ?? DEFAULT_MEETUP_MINUTES)
  const [error, setError] = useState<string | null>(null)
  const today = wallClock(new Date(), timeZone).date

  const submit = () => {
    setError(null)
    if (!date || !time) {
      setError('Pick a date and a time')
      return
    }
    const startsAt = fromWallClock(date, time, timeZone)
    if (!startsAt || startsAt.getTime() <= Date.now()) {
      setError('Pick a time in the future')
      return
    }
    save.mutate({ meetupId: props.meetupId, startsAt, timeZone, durationMinutes: length })
  }

  return (
    <form
      className="when-card__form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {!props.when ? (
        <p className="muted small">
          {props.decided
            ? 'Set a time and everyone gets a calendar invite by email.'
            : 'Optional. Once the vote picks a place, everyone gets a calendar invite for this time.'}
        </p>
      ) : props.decided ? (
        <p className="muted small">Everyone gets an updated calendar invite by email.</p>
      ) : null}
      {timeZone !== browserZone ? (
        <p className="muted small">Times are in the meetup's time zone, {timeZone.replace(/_/g, ' ')}.</p>
      ) : null}
      <div className="when-card__fields">
        <label>
          Date
          <input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label>
          <span className="row">
            <ClockIcon size={14} /> Time
          </span>
          <input type="time" value={time} step={900} onChange={(e) => setTime(e.target.value)} required />
        </label>
        <label>
          Length
          <select value={length} onChange={(e) => setLength(Number(e.target.value))}>
            {MEETUP_LENGTHS.map((m) => (
              <option key={m} value={m}>
                {lengthLabel(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? <span className="error">{error}</span> : null}
      {save.error ? <span className="error">{save.error.message}</span> : null}
      <div className="row wrap">
        <button type="submit" className="button" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : props.when ? 'Save the new time' : 'Set the time'}
        </button>
        {props.onCancel ? (
          <button type="button" className="ghost-button" onClick={props.onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  )
}

/** The member's own .ics file to download, and a Google Calendar link. */
function AddToCalendar({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const isSample = useIsSample()
  const calendar = useQuery(trpc.calendar.mine.queryOptions({ meetupId }))
  // The sample can't email anyone, so it doesn't ask.
  const email = useQuery(trpc.email.queryOptions(undefined, { enabled: !isSample }))
  if (!calendar.data) return calendar.error ? <p className="error">{calendar.error.message}</p> : null
  const { ics, filename, googleUrl } = calendar.data

  const download = () => {
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="when-card__calendar">
      <div className="row wrap">
        <button type="button" className="button" onClick={download}>
          Add to calendar (.ics)
        </button>
        <a className="ghost-button" href={googleUrl} target="_blank" rel="noreferrer">
          Google Calendar
        </a>
      </div>
      {isSample ? (
        <p className="muted small">
          In your own meetup, every member is also emailed the invite, with their own drive and directions.
        </p>
      ) : email.data?.delivers ? (
        <p className="muted small">Every member is also emailed the invite, with their own drive and directions.</p>
      ) : null}
    </div>
  )
}

/** "Saturday, Dec 5, 7:00 PM – 9:00 PM EST", in the meetup's own zone. */
export function describeWhen(when: When): string {
  const start = new Date(when.startsAt)
  const end = new Date(start.getTime() + when.durationMinutes * 60_000)
  const day = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: when.timeZone,
  }).format(start)
  const hours = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: when.timeZone,
    timeZoneName: 'short',
  })
  return `${day}, ${hours.formatRange(start, end)}`
}

function lengthLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const h = minutes / 60
  return Number.isInteger(h) ? `${h} hour${h === 1 ? '' : 's'}` : `${h} hours`
}
