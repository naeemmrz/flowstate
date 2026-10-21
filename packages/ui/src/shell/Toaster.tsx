import { useAtom } from 'jotai'
import { useEffect } from 'react'
import { toastAtom } from './atoms'

/** Messages stay this long (ms); with an action a little longer. */
const TTL = 6000
const TTL_ACTION = 9000

/** The app's one toast: bottom centre, above the status bar; a newer message replaces it. */
export function Toaster() {
  const [toast, setToast] = useAtom(toastAtom)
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
