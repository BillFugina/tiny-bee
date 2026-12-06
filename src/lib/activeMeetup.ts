import { createContext, useContext, useEffect } from 'react'

/** The open meetup as the site header shows it: its title, and whether the vote has picked a place. */
export type ActiveMeetup = { title: string; decided: boolean }

/** Lets the meetup page put its title in the site header while it's open. */
export const ActiveMeetupContext = createContext<(meetup: ActiveMeetup | null) => void>(() => {})

export function useActiveMeetupTitle(title: string, decided = false) {
  const setMeetup = useContext(ActiveMeetupContext)
  useEffect(() => {
    setMeetup(title ? { title, decided } : null)
    return () => setMeetup(null)
  }, [setMeetup, title, decided])
}
