import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import { toastAtom, viewAtom } from './atoms'

/** Messages stay this long (ms); one with an action (Undo) a little longer. */
export const TTL = 5000
export const TTL_ACTION = 8000

/**
 * The app's one toast: bottom right, above the status bar beside its "Autosaved" note (clear of
 * the plot's axis and the stage's own bottom strips); a newer message replaces it. It goes by
 * itself after a few seconds, but stays while the pointer is over it. Switching view drops a
 * message about the previous one (one raised with the switch itself stays).
 */
export function Toaster() {
  const [toast, setToast] = useAtom(toastAtom)
  const view = useAtomValue(viewAtom)
  const [hover, setHover] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on view changes only
  useEffect(() => {
    setToast((cur) => (cur && Date.now() - cur.id > 1000 ? null : cur))
  }, [view])
  useEffect(() => {
    if (!toast || hover) return
    const t = setTimeout(
      () => setToast((cur) => (cur?.id === toast.id ? null : cur)),
      toast.ttl ?? (toast.action ? TTL_ACTION : TTL),
    )
    return () => clearTimeout(t)
  }, [toast, hover, setToast])
  return (
    <div className="fs-toast-region" role="status" aria-live="polite">
      {toast && (
        <div
          className="fs-toast"
          key={toast.id}
          onPointerEnter={() => setHover(true)}
          onPointerLeave={() => setHover(false)}
        >
          <span className="fs-toast-text" data-testid="toast">
            {toast.text}
          </span>
          {toast.action && (
            <button
              type="button"
              className="fs-toast-action"
              data-testid="toast-action"
              onClick={() => {
                const run = toast.action?.run
                setToast(null)
                run?.()
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button
            type="button"
            className="fs-toast-close"
            aria-label="Dismiss message"
            onClick={() => setToast(null)}
          >
            ×
          </button>
        </div>
      )}
    </div>
  )
}
