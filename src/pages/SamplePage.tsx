import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createTRPCClient } from '@trpc/client'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { AppRouter } from '../../server/routers/index.js'
import { ArrowRightIcon } from '../components/icons'
import { authClient } from '../lib/auth-client'
import { SampleContext } from '../lib/sample'
import { TRPCProvider } from '../lib/trpc'
import { sampleLink } from '../sample/link'
import { SAMPLE_MEETUP_ID, type SampleStage } from '../sample/meetup'
import { MemberView } from './MeetupPage'

const STAGES: { stage: SampleStage; label: string }[] = [
  { stage: 'planning', label: 'Planning' },
  { stage: 'voting', label: 'Voting' },
  { stage: 'decided', label: 'Results' },
]

/**
 * A read-only meetup anyone can open without an account. The people and places
 * are made up, everything is answered in the browser, and every change fails
 * with a note that it's only a sample.
 */
export function SamplePage() {
  const { data: session } = authClient.useSession()
  const [params, setParams] = useSearchParams()
  const asked = params.get('view')
  const stage = STAGES.find((s) => s.stage === asked)?.stage ?? 'planning'

  const show = (next: SampleStage) => {
    setParams((p) => {
      p.set('view', next)
      p.delete('step')
      return p
    })
    window.scrollTo({ top: 0 })
  }

  return (
    <SampleContext.Provider value={true}>
      <section className="card sample-banner" aria-labelledby="sample-title">
        <div className="sample-banner__text">
          <p id="sample-title" className="kicker">
            Sample meetup
          </p>
          <p>
            Maya, Theo, Priya and Sam are made up, and so are the places. You're looking around as Maya, and nothing you
            do here saves.
          </p>
        </div>
        <div className="kind-chips" role="group" aria-label="Show the meetup while">
          {STAGES.map((s) => (
            <button
              key={s.stage}
              type="button"
              aria-pressed={stage === s.stage}
              className={stage === s.stage ? 'pill-button pill-button--on' : 'pill-button'}
              onClick={() => show(s.stage)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <Link to={session ? '/' : '/sign-in'} className="button sample-banner__start">
          Start your own <ArrowRightIcon size={16} />
        </Link>
      </section>
      <SampleMeetup key={stage} stage={stage} />
    </SampleContext.Provider>
  )
}

/** One stage of the sample, with its own cache so switching stages starts clean. */
function SampleMeetup({ stage }: { stage: SampleStage }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false },
          mutations: { retry: false },
        },
      }),
  )
  const [trpcClient] = useState(() => createTRPCClient<AppRouter>({ links: [sampleLink(stage)] }))
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <MemberView meetupId={SAMPLE_MEETUP_ID} />
      </TRPCProvider>
    </QueryClientProvider>
  )
}
