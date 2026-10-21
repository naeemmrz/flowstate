import { useAtom, useAtomValue } from 'jotai'
import { useEffect } from 'react'
import { toastAtom, viewAtom } from './atoms'

/** Messages stay this long (ms); with an action a little longer. */
const TTL = 6000
const TTL_ACTION = 9000

/**
 * The app's one toast: bottom left, beside the rail and above the status bar (clear of the stage's
 * own bottom strips); a newer message replaces it. Switching view drops a message about the
 * previous one (one raised with the switch itself stays).
 */
export function Toaster() {
  const [toast, setToast] = useAtom(toastAtom)
  const view = useAtomValue(viewAtom)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on view changes only
  useEffect(() => {
    setToast((cur) => (cur && Date.now() - cur.id > 1000 ? null : cur))
  }, [view])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(
      () => setToast((cur) => (cur?.id === toast.id ? null : cur)),
      toast.action ? TTL_ACTION : TTL,
    )
    return () => clearTimeout(t)
  }, [toast, setToast])
  return (
    <div className="fs-toast-region" role="status" aria-live="polite">
      {toast && (
        <div className="fs-toast" key={toast.id}>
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
