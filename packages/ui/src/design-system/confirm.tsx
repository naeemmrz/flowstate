import { useEffect, useState } from 'react'
import { Modal } from './components'

export interface ConfirmOptions {
  title: string
  message?: string
  /** Label of the confirming button (default "OK"). */
  confirmLabel?: string
  /** Destructive: the button is red and Cancel has the focus, so a stray Enter keeps the data. */
  danger?: boolean
}

type Request = ConfirmOptions & { resolve: (ok: boolean) => void }

let show: ((r: Request) => void) | null = null

/**
 * Ask a yes/no question in the app's own modal (themed, keyboard accessible: Escape cancels; Enter
 * confirms, except in a destructive question, where Cancel has the focus). Resolves true without asking when no ConfirmHost is mounted (tests).
 */
export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  const host = show
  if (!host) return Promise.resolve(true)
  return new Promise((resolve) => host({ ...opts, resolve }))
}

/** Renders the questions asked with `askConfirm`, one at a time. Mounted once by the shell. */
export function ConfirmHost() {
  const [queue, setQueue] = useState<Request[]>([])
  useEffect(() => {
    show = (r) => setQueue((q) => [...q, r])
    return () => {
      show = null
    }
  }, [])
  const ask = queue[0]
  if (!ask) return null
  const answer = (ok: boolean) => {
    ask.resolve(ok)
    setQueue((q) => q.slice(1))
  }
  return (
    <Modal
      key={queue.length}
      title={ask.title}
      onClose={() => answer(false)}
      role="alertdialog"
      testId="confirm-dialog"
    >
      {ask.message && <p className="fs-modal-body">{ask.message}</p>}
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button
          type="button"
          className="fsx-btn"
          data-testid="confirm-cancel"
          {...(ask.danger ? { 'data-autofocus': true } : {})}
          onClick={() => answer(false)}
        >
          Cancel
        </button>
        <button
          type="button"
          className={ask.danger ? 'fsx-btn fsx-btn-danger' : 'fsx-btn fsx-btn-primary'}
          data-testid="confirm-ok"
          {...(ask.danger ? {} : { 'data-autofocus': true })}
          onClick={() => answer(true)}
        >
          {ask.confirmLabel ?? 'OK'}
        </button>
      </div>
    </Modal>
  )
}
