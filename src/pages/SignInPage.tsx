import { useForm } from '@tanstack/react-form'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { z } from 'zod'
import { agentRedirect, authClient, isAgentSignIn } from '../lib/auth-client'
import { pageTitle, useDocumentTitle } from '../lib/pageTitle'
import { useTRPC } from '../lib/trpc'

const credentials = z.object({
  name: z.string(),
  email: z.email('Enter a valid email'),
  password: z.string().min(8, 'At least 8 characters'),
})

type Mode = 'sign-in' | 'sign-up'

export function SignInPage() {
  const [params] = useSearchParams()
  // An invite's "Create an account to join" lands here ready to sign up.
  const [mode, setMode] = useState<Mode>(params.get('mode') === 'sign-up' ? 'sign-up' : 'sign-in')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // True while the magic link request is out, so a second tap can't send a second email.
  const [sendingLink, setSendingLink] = useState(false)
  // True once sign-in worked and the page is handing off to the agent, so the button stays disabled.
  const [leaving, setLeaving] = useState(false)
  const navigate = useNavigate()
  const next = safeNext(params.get('next'))
  // An agent sent the member here to connect; after sign-in, Better Auth says where to go next.
  const forAgent = isAgentSignIn(params)
  const queryClient = useQueryClient()
  const trpc = useTRPC()
  const emailDelivers = useQuery(trpc.email.queryOptions()).data?.delivers
  useDocumentTitle(pageTitle(mode === 'sign-up' ? 'Create an account' : 'Sign in'))

  const form = useForm({
    defaultValues: { name: '', email: '', password: '' },
    validators: { onSubmit: credentials },
    onSubmit: async ({ value }) => {
      setError(null)
      setNotice(null)
      let result
      try {
        result =
          mode === 'sign-up'
            ? await authClient.signUp.email({
                name: value.name || value.email,
                email: value.email,
                password: value.password,
              })
            : await authClient.signIn.email({ email: value.email, password: value.password })
      } catch {
        setError("Couldn't reach the server. Check your connection and try again.")
        return
      }
      if (result.error) {
        setError(result.error.message || `Something went wrong (HTTP ${result.error.status})`)
        return
      }
      const agentNext = agentRedirect(result.data)
      if (agentNext) {
        setLeaving(true)
        window.location.assign(agentNext)
        return
      }
      await queryClient.invalidateQueries()
      await navigate(next)
    },
  })

  async function sendMagicLink() {
    setError(null)
    setNotice(null)
    const email = form.getFieldValue('email')
    if (!z.email().safeParse(email).success) {
      setError('Enter your email first')
      return
    }
    setSendingLink(true)
    let result
    try {
      result = await authClient.signIn.magicLink({ email, callbackURL: next })
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.")
      return
    } finally {
      setSendingLink(false)
    }
    if (result.error) setError(result.error.message || `Could not send the link (HTTP ${result.error.status})`)
    else if (emailDelivers === false)
      setNotice("This server doesn't send email, so the link went to the server log. It works for the next 10 minutes.")
    else setNotice('Link sent. Check your email; it works for the next 10 minutes.')
  }

  return (
    <section className="auth">
      <h1>{mode === 'sign-in' ? 'Sign in' : 'Create an account'}</h1>
      {forAgent ? <p className="muted">Sign in to connect your agent to Tiny Bee. You'll approve it next.</p> : null}
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault()
          void form.handleSubmit()
        }}
      >
        {mode === 'sign-up' ? (
          <form.Field name="name">
            {(field) => (
              <label>
                Name
                <input value={field.state.value} onChange={(e) => field.handleChange(e.target.value)} />
              </label>
            )}
          </form.Field>
        ) : null}
        {(['email', 'password'] as const).map((name) => (
          <form.Field key={name} name={name}>
            {(field) => (
              <label>
                {name === 'email' ? 'Email' : 'Password'}
                <input
                  type={name}
                  autoComplete={name === 'email' ? 'email' : mode === 'sign-up' ? 'new-password' : 'current-password'}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                />
                {field.state.meta.errors.map((err, i) => (
                  <span key={i} className="error">
                    {typeof err === 'string' ? err : err?.message}
                  </span>
                ))}
              </label>
            )}
          </form.Field>
        ))}
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(isSubmitting) => {
            const signingIn = isSubmitting || leaving
            return (
              <>
                <button type="submit" disabled={signingIn || sendingLink} aria-busy={signingIn}>
                  {signingIn
                    ? mode === 'sign-in'
                      ? 'Signing in…'
                      : 'Creating your account…'
                    : mode === 'sign-in'
                      ? 'Sign in'
                      : 'Sign up'}
                </button>
                {forAgent ? null : (
                  // A magic link opens in a new page and would drop the agent's request.
                  <button
                    type="button"
                    className="link"
                    onClick={sendMagicLink}
                    disabled={signingIn || sendingLink}
                    aria-busy={sendingLink}
                  >
                    {sendingLink ? 'Sending the link…' : 'Email me a sign-in link instead'}
                  </button>
                )}
              </>
            )
          }}
        </form.Subscribe>
        {/* Always in the page, so screen readers announce a message when it appears. */}
        <span className="error" role="alert">
          {error}
        </span>
        <span className="muted" role="status">
          {notice}
        </span>
      </form>
      <form.Subscribe selector={(s) => s.isSubmitting}>
        {(isSubmitting) => (
          <button
            type="button"
            className="link"
            disabled={isSubmitting || leaving || sendingLink}
            onClick={() => setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')}
          >
            {mode === 'sign-in' ? 'New here? Create an account' : 'Have an account? Sign in'}
          </button>
        )}
      </form.Subscribe>
    </section>
  )
}

/** Only same-site paths, so a crafted link can't bounce people elsewhere after sign-in. */
function safeNext(next: string | null): string {
  return next && /^\/(?![/\\])/.test(next) ? next : '/'
}
