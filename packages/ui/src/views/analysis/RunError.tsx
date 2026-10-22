import { Copy, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { copyTextOrSave } from '../../design-system/clipboard'

/**
 * A failed run: the full error text (selectable, with a Copy button) and a Retry that runs the same
 * settings again. The form or run it belongs to keeps its parameters.
 */
export function RunError({
  message,
  onRetry,
  retryLabel = 'Retry',
  busy = false,
}: {
  message: string
  onRetry?: () => void
  retryLabel?: string
  busy?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (await copyTextOrSave(message, { fileName: 'run-error.txt' })) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }
  return (
    <div className="fs-an-error fs-an-runerror" role="alert" data-testid="run-error">
      <pre className="fs-an-errtext" data-testid="run-error-text">
        {message}
      </pre>
      <div className="fs-an-errbtns">
        {onRetry && (
          <button
            type="button"
            className="fs-an-btn"
            data-testid="run-retry"
            disabled={busy}
            onClick={onRetry}
          >
            <RotateCcw size={12} /> {retryLabel}
          </button>
        )}
        <button
          type="button"
          className="fs-an-btn fs-an-btn-quiet"
          data-testid="run-error-copy"
          onClick={() => void copy()}
        >
          <Copy size={12} /> {copied ? 'Copied' : 'Copy error'}
        </button>
      </div>
    </div>
  )
}
