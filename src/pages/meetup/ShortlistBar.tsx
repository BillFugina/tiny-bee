import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ArrowDownIcon } from '../../components/icons'
import { useTRPC } from '../../lib/trpc'

/**
 * On a phone the shortlist and Open voting sit below every venue card, so this
 * bar stays at the bottom of the screen with the count and a way down to them.
 * It steps aside once the shortlist itself is on screen, and while someone is
 * typing, so it never covers a field above the keyboard.
 */
export function ShortlistBar({ meetupId, targetId }: { meetupId: string; targetId: string }) {
  const trpc = useTRPC()
  const shortlist = useQuery(trpc.shortlist.list.queryOptions({ meetupId }))
  const status = useQuery(trpc.vote.status.queryOptions({ meetupId }))
  const targetInView = useInView(targetId)
  const typing = useTyping()

  if (!shortlist.data || shortlist.data.phase !== 'planning') return null
  const { items, max } = shortlist.data
  const hidden = targetInView || typing
  const canOpen = status.data?.phase === 'planning' && status.data.canOpen

  const review = () => {
    const target = document.getElementById(targetId)
    if (!target) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
    target.focus({ preventScroll: true })
  }

  return (
    <div
      className={hidden ? 'shortlist-bar is-hidden' : 'shortlist-bar'}
      role="region"
      aria-label="Shortlist summary"
      inert={hidden}
    >
      <div className="shortlist-bar__inner">
        <p className="shortlist-bar__text">
          <strong>Shortlist</strong>
          <span aria-live="polite">
            {items.length} of {max} places
          </span>
          {canOpen ? <span className="shortlist-bar__hint">Ready to open voting</span> : null}
        </p>
        <button type="button" className="shortlist-bar__go" onClick={review}>
          Review <ArrowDownIcon size={16} />
        </button>
      </div>
    </div>
  )
}

/**
 * Whether the element with this id is on screen, or within a bar's height of
 * it, so the bar is gone before it could cover what sits just above.
 */
function useInView(id: string): boolean {
  const [inView, setInView] = useState(false)
  useEffect(() => {
    const el = document.getElementById(id)
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setInView(!!entry?.isIntersecting), {
      rootMargin: '0px 0px 96px 0px',
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [id])
  return inView
}

const NOT_TYPING = new Set(['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color', 'file', 'image'])

function isTypingField(el: Element | null): boolean {
  if (!el) return false
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLInputElement) return !NOT_TYPING.has(el.type)
  return el instanceof HTMLElement && el.isContentEditable
}

/** Whether focus is in a text field, which on a phone means the keyboard is up. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(() => isTypingField(document.activeElement))
  useEffect(() => {
    const update = () => setTyping(isTypingField(document.activeElement))
    // Focus is on <body> during focusout, so wait for wherever it lands next.
    let timer = 0
    const later = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(update, 0)
    }
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', later)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', later)
    }
  }, [])
  return typing
}
