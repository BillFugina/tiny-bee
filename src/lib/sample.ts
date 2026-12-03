import { createContext, useContext } from 'react'

/** True inside the sample meetup, where the people and places are made up. */
export const SampleContext = createContext(false)

export function useIsSample() {
  return useContext(SampleContext)
}
