const ACCESS_TOKEN_KEY = 'answer-map-access-token'

export const localAccessToken = readLocalAccessToken()

export function localApiHeaders() {
  return localAccessToken === null
    ? {}
    : { 'x-answer-map-token': localAccessToken }
}

export function authorizedFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (localAccessToken !== null) {
    headers.set('x-answer-map-token', localAccessToken)
  }
  return fetch(input, { ...init, headers })
}

function readLocalAccessToken() {
  const fragment = new URLSearchParams(window.location.hash.slice(1))
  const fragmentToken = fragment.get(ACCESS_TOKEN_KEY)

  if (isAccessToken(fragmentToken)) {
    try {
      window.sessionStorage.setItem(ACCESS_TOKEN_KEY, fragmentToken)
    } catch {
      // A hardened renderer may disable storage; the current page can still use the token.
    }
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    return fragmentToken
  }

  try {
    const stored = window.sessionStorage.getItem(ACCESS_TOKEN_KEY)
    return isAccessToken(stored) ? stored : null
  } catch {
    return null
  }
}

function isAccessToken(value: string | null): value is string {
  return value !== null && value.length >= 32 && value.length <= 256
}
