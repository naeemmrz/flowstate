import { useAtomValue } from 'jotai'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { viewAtom } from './atoms'

/** Focus target of last resort: the stage (main region) of the current view. */
export function focusMain(): void {
  document.getElementById('fs-main')?.focus({ preventScroll: true })
}

const usable = (el: HTMLElement) =>
  el.isConnected &&
  !el.closest('[inert],[hidden],[aria-hidden="true"]') &&
  el.getClientRects().length > 0 &&
  !(el as HTMLButtonElement).disabled

/**
 * Keeps keyboard focus somewhere sensible. When the focused element disappears (a dialog, menu,
 * the palette or an inline editor closes, or the view changes), focus returns to the last
 * still-present element that had it, else to the view's main region; never to <body>.
 */
export function FocusKeeper() {
  const view = useAtomValue(viewAtom)
  const history = useRef<HTMLElement[]>([])
  const switched = useRef(0)
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const t = e.target
      if (!(t instanceof HTMLElement)) return
      const h = history.current.filter((x) => x !== t && x.isConnected)
      h.push(t)
      history.current = h.slice(-24)
    }
    let pending = 0
    const check = () => {
      pending = 0
      const a = document.activeElement
      if (a && a !== document.body) return
      const last = history.current.at(-1)
      // Focus left on purpose (a click on empty space) stays where the user put it.
      if (!last || last.isConnected) return
      // Right after a view switch the new view's main region is the place to be.
      const back =
        Date.now() - switched.current < 500
          ? undefined
          : [...history.current].reverse().find(usable)
      if (back) back.focus({ preventScroll: true })
      else focusMain()
    }
    const mo = new MutationObserver(() => {
      if (!pending) pending = window.setTimeout(check, 30)
    })
    mo.observe(document.body, { childList: true, subtree: true })
    document.addEventListener('focusin', onFocus)
    return () => {
      mo.disconnect()
      window.clearTimeout(pending)
      document.removeEventListener('focusin', onFocus)
    }
  }, [])
  // A view switch from the keyboard leaves focus on the old view's (removed) element.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on view change only
  useLayoutEffect(() => {
    switched.current = Date.now()
  }, [view])
  // On load focus stays at the top of the page, so the first Tab reaches the skip links.
  const loaded = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on view change only
  useEffect(() => {
    if (!loaded.current) {
      loaded.current = true
      return
    }
    const t = window.setTimeout(() => {
      const a = document.activeElement
      if (!a || a === document.body || !a.isConnected) focusMain()
    }, 40)
    return () => window.clearTimeout(t)
  }, [view])
  return null
}
