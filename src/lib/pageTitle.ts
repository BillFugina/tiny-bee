import { useEffect } from 'react'

export const SITE_NAME = 'Tiny Bee'

/** What the signed-out home page is called, the same as its prerendered title. */
export const HOME_TITLE = 'Tiny Bee: plan a meetup everyone can actually make'

/** A page's browser tab title, like "Saturday lunch · Tiny Bee". No name gives just the site name. */
export function pageTitle(name?: string | null): string {
  const trimmed = name?.trim()
  return trimmed ? `${trimmed} · ${SITE_NAME}` : SITE_NAME
}

/** Sets the browser tab title while the page is open, and puts the site name back when it closes. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title
  }, [title])
  useEffect(
    () => () => {
      document.title = SITE_NAME
    },
    [],
  )
}
