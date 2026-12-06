/**
 * Remembers in this browser whether someone was signed in on their last visit,
 * so the home page can choose its layout before the session check answers,
 * which can take a few seconds on a cold start. A visitor then sees the sign-in
 * and sample buttons straight away, as the prerendered page already shows them.
 *
 * Only a hint for the first moments: the session check still decides what shows.
 */
export const SIGNED_IN_HINT_KEY = 'tiny-bee:signed-in'

/** True when this browser was signed in last time the session was checked. */
export function wasSignedIn(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_HINT_KEY) === '1'
  } catch {
    return false
  }
}

/** Notes the answer of a finished session check for the next visit. */
export function rememberSignedIn(signedIn: boolean) {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_HINT_KEY, '1')
    else localStorage.removeItem(SIGNED_IN_HINT_KEY)
  } catch {
    // Private windows and blocked site data: the page waits for the check, as before.
  }
}
