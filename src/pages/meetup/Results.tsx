import { useMutation, useQuery } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState } from 'react'
import type { AppRouter } from '../../../server/routers/index.js'
import { directionsUrl } from '../../../shared/ics.js'
import { CheckIcon, CrownIcon, MapPinIcon, NavigationIcon, TrophyIcon } from '../../components/icons'
import { useIsSample } from '../../lib/sample'
import { useTRPC } from '../../lib/trpc'
import { explainRound, isTieBreak, whyItWon } from './explainResult'
import { describeWhen, MeetupTime } from './MeetupTime'
import { WinnerMap } from './MeetupMaps'
import { TownCard } from './TownCard'
import { useInvalidateMeetup } from './useInvalidateMeetup'

type Status = inferRouterOutputs<AppRouter>['vote']['status']
type Result = NonNullable<Status['result']>
type ShortlistItem = inferRouterOutputs<AppRouter>['shortlist']['list']['items'][number]

/**
 * The decided screen: the winner, why it won, and what to do next (directions,
 * the time and a calendar invite, details to pass on), then the round-by-round count.
 */
export function Results({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const status = useQuery(trpc.vote.status.queryOptions({ meetupId }))
  const shortlist = useQuery(trpc.shortlist.list.queryOptions({ meetupId }))
  const fair = useQuery(trpc.meetups.fairAreas.queryOptions({ meetupId, averageWeight: 0 }))

  if (!status.data) return status.error ? <p className="error">{status.error.message}</p> : null
  const { result, turnout } = status.data
  if (!result) return null

  const final = result.rounds.at(-1)
  const winnerItem = result.winner ? shortlist.data?.items.find((item) => item.id === result.winner!.id) : undefined
  const winnerTown = winnerItem?.kind === 'town' ? winnerItem.townId : undefined
  const areas = fair.data ? [...fair.data.areas, ...fair.data.closestMisses] : []
  const winnerArea = winnerTown === undefined ? undefined : areas.find((a) => a.id === String(winnerTown))

  return (
    <div className="results">
      <div className="results__grid">
        <section className="results__hero" aria-labelledby="results-title">
          <p className="kicker kicker--line">Final results</p>
          {result.rounds.length ? (
            <p className="results__rounds">
              <span className="results__trophy" aria-hidden="true">
                <TrophyIcon size={20} />
              </span>
              {result.rounds.length === 1
                ? 'After one round of ranked-choice voting'
                : `After ${result.rounds.length} rounds of ranked-choice voting`}
            </p>
          ) : null}
          <h2 id="results-title" className="results__title">
            {result.winner ? (
              <>
                The group picked <span className="results__winner">{result.winner.label}!</span>
              </>
            ) : (
              'No winner this time'
            )}
          </h2>
          {final ? (
            <div className="results__why">
              <p className="field-label">Why it won</p>
              {whyItWon(result.rounds).map((sentence) => (
                <p key={sentence}>{sentence}</p>
              ))}
            </div>
          ) : (
            <p className="muted">Nobody voted, so there was nothing to count.</p>
          )}
          {result.winner ? null : <NoWinnerNextStep meetupId={meetupId} canReopen={status.data.canReopen} />}
          <dl className="stats">
            <div>
              <dt>Members voting</dt>
              <dd>
                {turnout.voted} of {turnout.members}
              </dd>
            </div>
            <div>
              <dt>Winning round</dt>
              <dd>{final ? `Round ${final.number}` : '–'}</dd>
            </div>
            <div>
              <dt>Places on the ballot</dt>
              <dd>{shortlist.data ? shortlist.data.items.length : '–'}</dd>
            </div>
          </dl>
        </section>
        {result.winner ? (
          <section className="results__spot" aria-labelledby="spot-title">
            <div className="results__spot-head">
              <h3 id="spot-title">
                <CrownIcon size={18} />
                Your meetup spot
              </h3>
              <span className="pill pill--accent">Selected</span>
            </div>
            {winnerItem?.venue ? (
              <VenueWinner meetupId={meetupId} itemId={winnerItem.id} venue={winnerItem.venue} />
            ) : winnerArea ? (
              <TownCard area={winnerArea} title={result.winner.label} />
            ) : (
              <article className="town-card">
                <header className="town-card__head">
                  <span className="town-card__pin" aria-hidden="true">
                    <MapPinIcon size={20} />
                  </span>
                  <h3 className="town-card__name">{result.winner.label}</h3>
                </header>
              </article>
            )}
            {winnerItem ? <SpotActions meetupId={meetupId} item={winnerItem} when={status.data.when} /> : null}
            <MeetupTime meetupId={meetupId} />
            {winnerItem ? <WinnerMap item={winnerItem} /> : null}
          </section>
        ) : null}
      </div>
      {result.winner ? null : <MeetupTime meetupId={meetupId} />}
      {final ? <Breakdown result={result} /> : null}
    </div>
  )
}

/**
 * What to do after a vote with no winner. A vote ends without one only when
 * nobody voted, so there's no top two to vote on again: the organizer puts the
 * same shortlist back up and opens a new vote when the group is ready.
 */
function NoWinnerNextStep({ meetupId, canReopen }: { meetupId: string; canReopen: boolean }) {
  const trpc = useTRPC()
  const invalidate = useInvalidateMeetup()
  const reopen = useMutation(trpc.vote.reopen.mutationOptions({ onSuccess: invalidate }))
  if (!canReopen) {
    return <p className="results__next muted">The organizer can reopen the shortlist for a new vote.</p>
  }
  return (
    <div className="results__next">
      <button type="button" disabled={reopen.isPending} onClick={() => reopen.mutate({ meetupId })}>
        {reopen.isPending ? 'Reopening…' : 'Reopen the shortlist'}
      </button>
      <p className="muted small">The same places stay on it. Open a new vote when everyone's ready.</p>
      {reopen.error ? <span className="error">{reopen.error.message}</span> : null}
    </div>
  )
}

/**
 * The next steps for the winning place: directions there, and the plan as text
 * to paste into a group chat. The sample's places are made up, so its
 * directions go to the town instead, and it says so.
 */
function SpotActions({ meetupId, item, when }: { meetupId: string; item: ShortlistItem; when: Status['when'] }) {
  const trpc = useTRPC()
  const isSample = useIsSample()
  const meetup = useQuery(trpc.meetups.get.queryOptions({ meetupId }))
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const venue = item.venue
  const name = venue?.name ?? item.label
  const where = venue ? [venue.name, venue.address ?? venue.town].filter(Boolean).join(', ') : item.label
  const directions = isSample
    ? `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', destination: venue?.town ?? item.label })}`
    : directionsUrl(item)
  const lines = [
    meetup.data?.title,
    where,
    when ? describeWhen(when) : null,
    isSample ? null : `Directions: ${directions}`,
    isSample ? null : `The meetup: ${window.location.origin}/m/${meetupId}`,
  ]
  const details = lines.filter(Boolean).join('\n')

  const copyDetails = async () => {
    try {
      await navigator.clipboard.writeText(details)
      setCopy('copied')
      setTimeout(() => setCopy('idle'), 2000)
    } catch {
      setCopy('failed')
    }
  }

  return (
    <div className="spot-actions">
      <div className="row wrap">
        <a className="button" href={directions} target="_blank" rel="noreferrer">
          <NavigationIcon size={16} />
          Directions
        </a>
        <button type="button" className="ghost-button" onClick={copyDetails}>
          {copy === 'copied' ? <CheckIcon size={16} /> : null}
          {copy === 'copied' ? 'Copied' : 'Copy details'}
        </button>
      </div>
      {isSample ? (
        <p className="muted small">{name} is made up, so directions go to the town.</p>
      ) : (
        <p className="muted small">Copy details gives you the place, time and directions to paste anywhere.</p>
      )}
      {copy === 'failed' ? <p className="error small">This browser didn't allow copying.</p> : null}
    </div>
  )
}

type Venue = NonNullable<ShortlistItem['venue']>

/** The winning venue with everyone's drive to it and its address. */
function VenueWinner({ meetupId, itemId, venue }: { meetupId: string; itemId: string; venue: Venue }) {
  const trpc = useTRPC()
  const times = useQuery(trpc.venues.shortlistTimes.queryOptions({ meetupId }))
  const area = times.data?.items.find((i) => i.id === itemId)
  const details = venue.address ? (
    <div className="venue-details">
      <p className="venue-details__address">{venue.address}</p>
    </div>
  ) : null
  const subtitle = [venue.category, venue.town].filter(Boolean).join(' · ')
  if (!area) {
    return (
      <article className="town-card">
        <header className="town-card__head">
          <span className="town-card__pin" aria-hidden="true">
            <MapPinIcon size={20} />
          </span>
          <div>
            <h3 className="town-card__name">{venue.name}</h3>
            <p className="town-card__sub">{subtitle}</p>
          </div>
        </header>
        {details}
      </article>
    )
  }
  return (
    <TownCard
      area={{ ...area, id: itemId, name: venue.name, isMidpoint: false }}
      title={venue.name}
      subtitle={subtitle}
      details={details}
    />
  )
}

function Breakdown({ result }: { result: Result }) {
  const [open, setOpen] = useState(false)
  const rows = new Map<string, { label: string; votes: number; note: string }>()
  for (const round of result.rounds) {
    for (const t of round.tallies) {
      const note =
        round.winner === t.label
          ? `Winner · round ${round.number}`
          : round.eliminated === t.label
            ? `Out in round ${round.number}`
            : 'Final round'
      rows.set(t.id, { label: t.label, votes: t.votes, note })
    }
  }
  const list = [...rows.values()].sort((a, b) => b.votes - a.votes)
  const top = Math.max(1, ...list.map((r) => r.votes))
  return (
    <section className="card breakdown" aria-labelledby="breakdown-title">
      <div className="breakdown__head">
        <div>
          <p className="kicker">Ranked-choice results</p>
          <h3 id="breakdown-title" className="section-title">
            Vote breakdown
          </h3>
          <p className="muted small">Each place's votes in the last round it was counted.</p>
        </div>
        {result.rounds.length > 1 ? (
          <button type="button" className="ghost-button" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide round detail' : 'View round detail'}
          </button>
        ) : null}
      </div>
      <ul className="bars">
        {list.map((r) => (
          <li key={r.label} className={r.note.startsWith('Winner') ? 'bars__row bars__row--win' : 'bars__row'}>
            <span className="bars__label">
              <strong>{r.label}</strong>
              <span className="muted small">{r.note}</span>
            </span>
            <span className="bars__track" aria-hidden="true">
              <span className="bars__fill" style={{ width: `${(r.votes / top) * 100}%` }} />
            </span>
            <span className="bars__votes">{r.votes === 1 ? '1 vote' : `${r.votes} votes`}</span>
          </li>
        ))}
      </ul>
      {open ? (
        <ol className="rounds">
          {result.rounds.map((round) => (
            <li key={round.number} className="round-card">
              <div className="round-card__head">
                <p className="field-label">Round {round.number}</p>
                {isTieBreak(round) ? <span className="pill">Tie-break</span> : null}
              </div>
              <p className="round-card__tallies small">
                {round.tallies.map((t) => `${t.label}: ${t.votes === 1 ? '1 vote' : `${t.votes} votes`}`).join(' · ')}
              </p>
              <p>{explainRound(round, result.rounds)}</p>
              {round.exhausted ? (
                <p className="muted small">
                  {round.exhausted === 1 ? '1 ballot has' : `${round.exhausted} ballots have`} no places left to count.
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      <p className="muted small breakdown__foot">Ballots are counted without names.</p>
    </section>
  )
}
