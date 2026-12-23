declare const __APP_VERSION__: string | undefined

/** Release version injected by the web build (taken from the desktop config); "dev" outside a build. */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'
export const REPO_URL = 'https://github.com/naeemmrz/flowstate'
export const RELEASES_URL = `${REPO_URL}/releases`
const LATEST_API = 'https://api.github.com/repos/naeemmrz/flowstate/releases/latest'

const parse = (v: string): number[] =>
  (v.replace(/^v/i, '').split('-')[0] ?? '').split('.').map((n) => Number.parseInt(n, 10) || 0)

/** True when `latest` is a higher semver than `current`. */
export function isNewer(latest: string, current: string): boolean {
  const a = parse(latest)
  const b = parse(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return false
}

export type UpdateCheck =
  | { state: 'current'; latest: string }
  | { state: 'available'; latest: string; url: string }
  | { state: 'unavailable'; reason: string }

/**
 * Ask GitHub for the latest release. Anything but a clear answer is reported as "unavailable",
 * never as "up to date".
 */
export async function checkForUpdates(current: string = APP_VERSION): Promise<UpdateCheck> {
  try {
    const res = await fetch(LATEST_API, { headers: { Accept: 'application/vnd.github+json' } })
    // GitHub allows a limited number of questions per hour from one address
    if (res.status === 403 || res.status === 429)
      return {
        state: 'unavailable',
        reason: 'GitHub is limiting requests from this network. Try again later.',
      }
    if (res.status === 404) return { state: 'unavailable', reason: 'No release found.' }
    if (!res.ok) return { state: 'unavailable', reason: `GitHub answered ${res.status}.` }
    const body = (await res.json()) as { tag_name?: string; html_url?: string }
    const latest = (body.tag_name ?? '').replace(/^v/i, '')
    if (!latest) return { state: 'unavailable', reason: 'No release found.' }
    return isNewer(latest, current)
      ? { state: 'available', latest, url: body.html_url ?? RELEASES_URL }
      : { state: 'current', latest }
  } catch {
    return {
      state: 'unavailable',
      reason: "Couldn't reach GitHub. Check your connection, or open the releases page.",
    }
  }
}
