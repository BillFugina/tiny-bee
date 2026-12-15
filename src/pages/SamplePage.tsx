import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createTRPCClient } from '@trpc/client'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { AppRouter } from '../../server/routers/index.js'
import { ArrowRightIcon } from '../components/icons'
import { authClient } from '../lib/auth-client'
import { SampleContext } from '../lib/sample'
import { TRPCProvider, useTRPCClient } from '../lib/trpc'
import { sampleLink } from '../sample/link'
import {
  newSampleState,
  SAMPLE_MEETUP_ID,
  type SampleMapsConfig,
  type SampleStage,
  type SampleState,
} from '../sample/meetup'
import { MemberView } from './MeetupPage'

const STAGES: { stage: SampleStage; label: string }[] = [
  { stage: 'planning', label: 'Planning' },
  { stage: 'voting', label: 'Voting' },
  { stage: 'decided', label: 'Results' },
]

/**
 * A meetup anyone can open without an account. The people and places are made
 * up and everything is answered in the browser. What the visitor does (a place
 * shortlisted, a message, a vote) plays out on the page and is never saved.
 */
export function SamplePage() {
  const { data: session } = authClient.useSession()
  const [params, setParams] = useSearchParams()
  const asked = params.get('view')
  const stage = STAGES.find((s) => s.stage === asked)?.stage ?? 'planning'
  // What the visitor has done here, kept for as long as the page is open.
  const [state] = useState<SampleState>(newSampleState)
  // The app's own map key, so the made-up places show on a map. Asked for once, and only when a map is wanted.
  const app = useTRPCClient()
  const [mapsConfig] = useState(() => {
    let asked: Promise<SampleMapsConfig> | undefined
    return () => {
      asked ??= app.maps.config.query().catch(() => null)
      return asked
    }
  })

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
          <p className="sample-banner__long">
            Maya, Theo, Priya and Sam are made up, and so are the places. You're Maya, so go ahead and try things: it
            all plays out on this page, and nothing is saved.
          </p>
          {/* Phones get one line, so the meetup itself starts on the first screen. */}
          <p className="sample-banner__short">You're Maya, and nothing here is saved.</p>
        </div>
        <div className="kind-chips" role="group" aria-label="Show the meetup while">
          {STAGES.map((s) => (
            <button
              key={s.stage}
              type="button"
              aria-pressed={stage === s.stage}
              className={stage === s.stage ? 'pill-button pill-button--on' : 'pill-button'}
              onClick={() => {
                if (s.stage === stage) return
                // Jumping to a stage shows it as it starts: the visitor's shortlist and chat stay, their vote doesn't.
                state.ballot = null
                state.deadline = undefined
                show(s.stage)
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <Link to={session ? '/' : '/sign-in'} className="button sample-banner__start">
          Start your own <ArrowRightIcon size={16} />
        </Link>
      </section>
      <SampleMeetup key={stage} stage={stage} state={state} onStage={show} mapsConfig={mapsConfig} />
    </SampleContext.Provider>
  )
}

/** One stage of the sample, with its own cache so switching stages starts clean. */
function SampleMeetup(props: {
  stage: SampleStage
  state: SampleState
  onStage: (next: SampleStage) => void
  mapsConfig: () => Promise<SampleMapsConfig>
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false },
          mutations: { retry: false },
        },
      }),
  )
  const [trpcClient] = useState(() =>
    createTRPCClient<AppRouter>({
      links: [sampleLink(props.stage, { state: props.state, onStage: props.onStage, mapsConfig: props.mapsConfig })],
    }),
  )
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <MemberView meetupId={SAMPLE_MEETUP_ID} />
      </TRPCProvider>
    </QueryClientProvider>
  )
}
