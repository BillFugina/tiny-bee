import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router'
import { useActiveMeetupTitle } from '../lib/activeMeetup'
import { authClient } from '../lib/auth-client'
import { pageTitle, useDocumentTitle } from '../lib/pageTitle'
import {
  currentStep,
  nextStep,
  planSteps,
  previousStep,
  STEP_LABEL,
  stepOpen,
  type PlanContext,
  type PlanStep,
} from '../lib/meetupView'
import { useTRPC } from '../lib/trpc'
import { useWideLayout } from '../lib/useWideLayout'
import { FairAreas } from './meetup/FairAreas'
import { InvitePanel } from './meetup/InvitePanel'
import { MeetupTime } from './meetup/MeetupTime'
import { MoreTools } from './meetup/MoreTools'
import { Planner } from './meetup/Planner'
import { ReadyToVote } from './meetup/ReadyToVote'
import { Results } from './meetup/Results'
import { Shortlist } from './meetup/Shortlist'
import { ShortlistBar } from './meetup/ShortlistBar'
import { VenueNeeds } from './meetup/VenueNeeds'
import { StatusBand, type Stage } from './meetup/StatusBand'
import { Vote } from './meetup/Vote'
import { useLiveMeetup } from './meetup/useLiveMeetup'
import { ArrowRightIcon, MapPinIcon, SparklesIcon, UsersIcon } from '../components/icons'

export function MeetupPage() {
  const { meetupId = '' } = useParams()
  const location = useLocation()
  const { data: session, isPending } = authClient.useSession()

  if (isPending) return <p className="muted">Loading…</p>
  if (!session) return <SignedOutInvite meetupId={meetupId} next={location.pathname} />
  return <SignedInMeetup meetupId={meetupId} />
}

/** The tab title while a meetup loads, once it's found, or when the link leads nowhere. */
function meetupPageTitle(isPending: boolean, title: string | undefined): string {
  if (isPending) return pageTitle()
  return pageTitle(title ?? 'Meetup not found')
}

/**
 * The invite link before sign-in: which meetup, who sent it, what Tiny Bee
 * does, and a way in that comes back here. Shows only the title and the
 * organizer's name; members, starts and places stay behind sign-in.
 */
function SignedOutInvite({ meetupId, next }: { meetupId: string; next: string }) {
  const trpc = useTRPC()
  const invite = useQuery(trpc.meetups.invitePreview.queryOptions({ meetupId }, { retry: false }))
  const back = encodeURIComponent(next)
  useDocumentTitle(meetupPageTitle(invite.isPending, invite.data?.title))

  if (invite.isPending) return <p className="muted">Loading…</p>
  if (!invite.data) {
    return (
      <section className="card narrow">
        <h1>Meetup not found</h1>
        <p className="muted">Check the link, or ask whoever shared it for a new one.</p>
        <Link to="/">Go to the Tiny Bee home page</Link>
      </section>
    )
  }
  const { title, organizer } = invite.data
  return (
    <section className="card narrow invite" aria-labelledby="invite-title">
      <p className="kicker kicker--icon">
        <UsersIcon size={16} />
        You're invited
      </p>
      <h1 id="invite-title">{title}</h1>
      <p className="lead invite__lead">
        {organizer
          ? `${organizer} is planning this meetup on Tiny Bee.`
          : 'You were invited to plan this meetup on Tiny Bee.'}
      </p>
      <ul className="invite__how">
        <li>
          <MapPinIcon size={18} />
          <span>Tell the planner where you're starting from and the longest drive you'd make.</span>
        </li>
        <li>
          <SparklesIcon size={18} />
          <span>Tiny Bee finds places that are fair for everyone, and the group picks one with a ranked vote.</span>
        </li>
      </ul>
      <Link to={`/sign-in?mode=sign-up&next=${back}`} className="button button--large invite__join">
        Create an account to join <ArrowRightIcon size={18} />
      </Link>
      <p className="muted small">
        Already have an account? <Link to={`/sign-in?next=${back}`}>Sign in</Link>
      </p>
    </section>
  )
}

function SignedInMeetup({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [, setParams] = useSearchParams()
  const preview = useQuery(trpc.meetups.preview.queryOptions({ meetupId }, { retry: false }))
  useDocumentTitle(meetupPageTitle(preview.isPending, preview.data?.title))
  const join = useMutation(
    trpc.meetups.join.mutationOptions({
      onSuccess: () => {
        // A new member starts in their planner, even when saved preferences
        // already gave them a start and two members are ready: they should see
        // what was filled in and change it before the venues.
        setParams(
          (p) => {
            p.set('step', 'start')
            return p
          },
          { replace: true },
        )
        // Joining may fill in saved preferences, so both refresh.
        return Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.meetups.pathKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.profile.pathKey() }),
        ])
      },
    }),
  )

  if (preview.isPending) return <p className="muted">Loading…</p>
  if (!preview.data) {
    return (
      <section className="card narrow">
        <h1>Meetup not found</h1>
        <p className="muted">Check the link, or ask whoever shared it for a new one.</p>
        <Link to="/">Back to your meetups</Link>
      </section>
    )
  }
  if (!preview.data.isMember) {
    const { title, organizer, memberCount } = preview.data
    return (
      <section className="card narrow">
        <h1>{title}</h1>
        <p>
          {organizer ? `${organizer} invited you.` : 'You were invited.'}{' '}
          {memberCount === 1 ? '1 person has' : `${memberCount} people have`} joined so far.
        </p>
        <button type="button" disabled={join.isPending} onClick={() => join.mutate({ meetupId })}>
          {join.isPending ? 'Joining…' : 'Join this meetup'}
        </button>
        {join.error ? <span className="error">{join.error.message}</span> : null}
      </section>
    )
  }
  return <MemberView meetupId={meetupId} />
}

const SHORTLIST_SIDE_ID = 'shortlist-side'

export function MemberView({ meetupId }: { meetupId: string }) {
  const trpc = useTRPC()
  const meetup = useQuery(trpc.meetups.get.queryOptions({ meetupId }))
  useLiveMeetup(meetupId)
  useActiveMeetupTitle(meetup.data?.title ?? '', meetup.data?.phase === 'decided')
  useDocumentTitle(pageTitle(meetup.data?.title))
  const [inviteOpen, setInviteOpen] = useState(false)
  const [params, setParams] = useSearchParams()
  const wide = useWideLayout()

  const members = meetup.data?.members ?? []
  const phase = meetup.data?.phase
  const me = members.find((m) => m.isMe)
  const ctx: PlanContext = {
    isOrganizer: me?.role === 'organizer',
    meReady: !!(me?.start && me.maxMinutes),
    ready: members.filter((m) => m.start && m.maxMinutes).length,
  }
  const asked = params.get('step')
  const step = currentStep(asked, ctx)

  // Pin the step a visit starts on, so saving a start from the chat doesn't
  // swap the page out from under the conversation.
  const shouldPin = phase === 'planning' && !!me && asked === null
  useEffect(() => {
    if (!shouldPin) return
    setParams(
      (p) => {
        p.set('step', step)
        return p
      },
      { replace: true },
    )
  }, [shouldPin, step, setParams])

  if (meetup.isPending) return <p className="muted">Loading…</p>
  if (!meetup.data) return <p className="error">{meetup.error?.message ?? 'Could not load this meetup.'}</p>

  const { title } = meetup.data
  const stage: Stage =
    phase === 'decided' ? 'decided' : phase === 'voting' ? 'voting' : ctx.ready < 2 ? 'gathering' : 'shortlisting'
  const steps = planSteps(ctx.isOrganizer)
  const goTo = (next: PlanStep) => {
    setParams((p) => {
      p.set('step', next)
      return p
    })
    window.scrollTo({ top: 0 })
  }
  const kicker = `Step ${steps.indexOf(step) + 1} of ${steps.length}`
  const after = nextStep(step, ctx.isOrganizer)
  const nextButton =
    after && stepOpen(after, ctx) ? (
      <button type="button" className="button" onClick={() => goTo(after)}>
        {after === 'invite' ? 'Next: invite your group' : 'Find venues'}
        <ArrowRightIcon size={16} />
      </button>
    ) : after === 'towns' ? (
      <p className="muted small">
        {ctx.ready === 0 || (ctx.ready === 1 && ctx.meReady)
          ? 'Venues open once someone else adds a starting point. This page updates on its own.'
          : 'Venues open once two members have a starting point.'}
      </p>
    ) : null

  const openOffered = (target: PlanStep) => {
    if (stepOpen(target, ctx)) goTo(target)
  }
  const planner = me ? <Planner meetupId={meetupId} me={me} onOffer={openOffered} /> : null
  let body
  if (phase === 'planning') {
    const nav = <StepNav steps={steps} current={step} ctx={ctx} onGo={goTo} />
    if (step === 'start') {
      body = (
        <div className="setup">
          {nav}
          {me ? <Planner meetupId={meetupId} me={me} kicker={kicker} onOffer={openOffered} /> : null}
          {ctx.meReady ? <div className="step-next">{nextButton}</div> : null}
        </div>
      )
    } else if (step === 'invite') {
      body = (
        <div className="setup setup--wide">
          {nav}
          <header className="view-head view-head--center">
            <p className="kicker kicker--icon">
              <UsersIcon size={16} />
              {kicker}
            </p>
            <h2 className="view-title">Invite your group.</h2>
            <p className="view-lead">
              Send the link to everyone coming. Each person tells their own planner where they're starting from.
            </p>
          </header>
          <InvitePanel meetupId={meetupId} title={title} members={members} />
          <div className="step-next">{nextButton}</div>
        </div>
      )
    } else {
      body = (
        <div className="discovery">
          {nav}
          <div className="view-head">
            <p className="kicker kicker--icon">
              <SparklesIcon size={16} />
              {kicker}
            </p>
            <h2 className="view-title">Find the fairest place for everyone.</h2>
            <p className="view-lead">
              Tiny Bee matched everyone's starting points and looks for venues in the fairest towns between them.
              Shortlist a few, and one vote settles where you meet.
            </p>
          </div>
          {/* On a phone the needs fold above the venues, and a bar pinned to the bottom leads to the shortlist below them. */}
          <FairAreas
            meetupId={meetupId}
            before={wide ? undefined : <VenueNeeds meetupId={meetupId} folded />}
            aside={
              <aside id={SHORTLIST_SIDE_ID} tabIndex={-1} className="discovery__side" aria-label="Shortlist">
                <Shortlist meetupId={meetupId} />
                <ReadyToVote meetupId={meetupId} />
                <MeetupTime meetupId={meetupId} />
                {wide ? <VenueNeeds meetupId={meetupId} /> : null}
              </aside>
            }
          />
          {wide ? null : <ShortlistBar meetupId={meetupId} targetId={SHORTLIST_SIDE_ID} />}
        </div>
      )
    }
  } else {
    body = (
      <>
        {phase === 'voting' && me ? <Vote meetupId={meetupId} userId={me.userId} /> : null}
        {/* Once decided, the results show when you meet beside the winning place. */}
        {phase === 'decided' ? <Results meetupId={meetupId} /> : <MeetupTime meetupId={meetupId} />}
        <MoreTools planner={planner} meetupId={meetupId} />
      </>
    )
  }

  const before = phase === 'planning' ? previousStep(step, ctx.isOrganizer) : null
  return (
    <div className="meetup">
      <StatusBand
        meetupId={meetupId}
        title={title}
        stage={stage}
        memberCount={members.length}
        inviteOpen={inviteOpen}
        onToggleInvite={() => setInviteOpen((open) => !open)}
        back={before ? { label: STEP_LABEL[before].toLowerCase(), onBack: () => goTo(before) } : undefined}
      />
      {inviteOpen && !(phase === 'planning' && step === 'invite') ? (
        <InvitePanel meetupId={meetupId} title={title} members={members} />
      ) : null}
      {body}
    </div>
  )
}

/** The row of planning steps; open ones can be jumped to, the towns wait for two starting points. */
function StepNav(props: { steps: PlanStep[]; current: PlanStep; ctx: PlanContext; onGo: (step: PlanStep) => void }) {
  return (
    <nav className="step-nav" aria-label="Planning steps">
      <ol>
        {props.steps.map((s, i) => {
          const open = stepOpen(s, props.ctx)
          const here = s === props.current
          return (
            <li key={s}>
              <button
                type="button"
                className={`step-nav__step${here ? ' is-current' : ''}`}
                aria-current={here ? 'step' : undefined}
                disabled={!open}
                title={open ? undefined : 'Opens once two members have a starting point'}
                onClick={() => props.onGo(s)}
              >
                <span className="step-nav__num" aria-hidden="true">
                  {i + 1}
                </span>
                {STEP_LABEL[s]}
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
