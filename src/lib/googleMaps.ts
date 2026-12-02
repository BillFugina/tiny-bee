/**
 * Loads Google's Maps JavaScript API once per page, with the browser key the
 * server hands out. No SDK: one script tag and Google's own importLibrary.
 */

const CALLBACK = '__tinyBeeMapsLoaded'

let loading: Promise<void> | undefined
let authFailed = false
const authListeners = new Set<() => void>()

declare global {
  interface Window {
    [CALLBACK]?: () => void
    gm_authFailure?: () => void
  }
}

export function loadGoogleMaps(key: string): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Maps only load in a browser'))
  loading ??= new Promise<void>((resolve, reject) => {
    window[CALLBACK] = () => resolve()
    // Google calls this when the key is wrong or not allowed on this address.
    window.gm_authFailure = () => {
      authFailed = true
      for (const listener of authListeners) listener()
    }
    const script = document.createElement('script')
    const params = new URLSearchParams({ key, v: 'weekly', loading: 'async', callback: CALLBACK })
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`
    script.async = true
    script.onerror = () => {
      loading = undefined
      script.remove()
      reject(new Error("Google Maps didn't load"))
    }
    document.head.append(script)
  })
  return loading
}

/** Whether Google turned the key down. Calls back if it does later. */
export function onMapsAuthFailure(listener: () => void): () => void {
  if (authFailed) listener()
  authListeners.add(listener)
  return () => authListeners.delete(listener)
}
