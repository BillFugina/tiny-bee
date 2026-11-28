import { useLayoutEffect, useRef } from 'react'

const SLIDE_MS = 180

/**
 * Slides list rows to their new places whenever the order changes, instead of
 * letting them jump (the FLIP technique: measure, invert, then play).
 * Give each row `rowRef(id)` as its ref. `isMoving(id)` is true while a row is
 * still sliding, so a drag can ignore a row that is passing under the pointer.
 */
export function useSlideRows(order: readonly string[]) {
  const rows = useRef(new Map<string, HTMLElement>())
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const tops = useRef(new Map<string, number>())
  const moving = useRef(new Map<string, number>())
  const key = order.join('\n')

  useLayoutEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const started: HTMLElement[] = []
    for (const [id, el] of rows.current) {
      const before = tops.current.get(id)
      const after = el.offsetTop
      tops.current.set(id, after)
      if (reduce || before === undefined) continue
      // Start from where the row is drawn now, which may be mid-slide.
      const shown = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
      const delta = before + shown - after
      if (Math.abs(delta) < 1) continue
      el.style.transition = 'none'
      el.style.transform = `translateY(${delta}px)`
      started.push(el)
      moving.current.set(id, performance.now() + SLIDE_MS)
    }
    if (!started.length) return
    void started[0]!.offsetHeight // apply the starting offsets before animating
    for (const el of started) {
      el.style.transition = `transform ${SLIDE_MS}ms ease`
      el.style.transform = ''
    }
  }, [key])

  return {
    rowRef(id: string) {
      let ref = refs.current.get(id)
      if (!ref) {
        ref = (el) => {
          if (el) rows.current.set(id, el)
          else {
            rows.current.delete(id)
            tops.current.delete(id)
          }
        }
        refs.current.set(id, ref)
      }
      return ref
    },
    isMoving(id: string) {
      return (moving.current.get(id) ?? 0) > performance.now()
    },
  }
}
