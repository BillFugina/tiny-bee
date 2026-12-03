import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { CompassIcon } from '../../components/icons'
import { useTRPC } from '../../lib/trpc'
import { VenueFinder } from './VenueFinder'

const WEIGHTS = [0, 0.25, 0.5, 0.75, 1]
const MIDDLE = [
  'Balanced for fairness',
  'Balanced for fairness',
  'Perfectly balanced',
  'Optimized for the group',
  'Optimized for the group',
]

function middleLabel(step: number) {
  return MIDDLE[step] ?? MIDDLE[0]!
}

/**
 * Where to meet: the Favor slider picks which fair towns to look in, and the
 * venues found there are what the group votes on. `before` sits between the
 * Venues heading and the list, for filters that change the results.
 */
export function FairAreas({ meetupId, aside, before }: { meetupId: string; aside?: ReactNode; before?: ReactNode }) {
  const trpc = useTRPC()
  const [step, setStep] = useState(0)
  const averageWeight = WEIGHTS[step]!
  const fair = useQuery(
    trpc.meetups.fairAreas.queryOptions({ meetupId, averageWeight }, { placeholderData: keepPreviousData }),
  )

  let main: ReactNode
  if (fair.isPending) {
    main = <p className="muted">Working it out…</p>
  } else if (!fair.data) {
    main = <p className="error">{fair.error?.message ?? 'Could not work out where to look.'}</p>
  } else if (fair.data.ready < 2) {
    main = (
      <div className="empty-card">
        <p>
          <strong>Venues show up here.</strong>
        </p>
        <p className="muted">
          This needs at least two starting points.
          {fair.data.waitingOn.length ? ` Still waiting on: ${fair.data.waitingOn.join(', ')}.` : ''}
        </p>
      </div>
    )
  } else {
    const towns = (fair.data.areas.length ? fair.data.areas : fair.data.closestMisses)
      .filter((a) => !a.isMidpoint)
      .map((a) => ({ id: a.id, name: a.name, lat: a.lat, lng: a.lng }))
    main = (
      <>
        <VenueFinder
          meetupId={meetupId}
          averageWeight={averageWeight}
          fairTowns={towns}
          overLimit={!fair.data.areas.length}
        />
        {fair.data.waitingOn.length ? (
          <p className="muted small">Not counted yet: {fair.data.waitingOn.join(', ')}.</p>
        ) : null}
        {fair.data.estimated ? (
          <p className="muted small">Drive times are rough estimates from distance right now.</p>
        ) : (
          <p className="muted small">
            Real road times without traffic, from <a href="https://www.geoapify.com/">Geoapify</a> with{' '}
            <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> data.
          </p>
        )}
      </>
    )
  }

  const ready = fair.data?.ready ?? 0
  return (
    <div className="fair">
      {ready >= 2 ? (
        <section className="card favor" aria-labelledby="favor-title">
          <div className="favor__head">
            <span className="favor__icon" aria-hidden="true">
              <CompassIcon size={20} />
            </span>
            <div>
              <h3 id="favor-title">Favor</h3>
              <p className="muted small">Choose what fair means, and Tiny Bee looks for venues in those towns.</p>
            </div>
          </div>
          <div className="favor__scale favor__scale--top" aria-hidden="true">
            <span>Shortest longest drive</span>
            <span>Least driving overall</span>
          </div>
          <input
            type="range"
            aria-labelledby="favor-title"
            aria-valuetext={middleLabel(step)}
            min={0}
            max={WEIGHTS.length - 1}
            step={1}
            value={step}
            onChange={(e) => setStep(e.target.valueAsNumber)}
          />
          <div className="favor__scale" aria-hidden="true">
            <span>Equal journeys</span>
            <strong>{middleLabel(step)}</strong>
            <span>Fastest total</span>
          </div>
        </section>
      ) : null}
      <div className={aside ? 'fair__grid' : undefined}>
        <section className="fair__list" aria-labelledby="venues-title">
          <div className="section-head">
            <div>
              <p className="kicker">
                {ready >= 2 ? `Based on ${ready} starting points` : 'Waiting on starting points'}
              </p>
              <h3 id="venues-title" className="section-title">
                Venues
              </h3>
            </div>
          </div>
          {before}
          {main}
        </section>
        {aside}
      </div>
    </div>
  )
}
