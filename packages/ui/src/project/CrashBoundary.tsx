import { pauseAutosave, useWorkspace } from '@flowstate/state'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { downloadRaw, recoverWithNewProject } from './commands'
import './ui.css'
import './dialogs.css'

/** Hidden switch to try the crash screen: `localStorage['flowstate.crashTest'] = '1'` (once). */
let crashTest = (() => {
  try {
    const on = globalThis.localStorage?.getItem('flowstate.crashTest') === '1'
    if (on) globalThis.localStorage.removeItem('flowstate.crashTest')
    return on
  } catch {
    return false
  }
})()
function CrashProbe() {
  if (crashTest) throw new Error('Crash test')
  return null
}

interface State {
  error: Error | null
  stack: string
  busy: boolean
  note: string
}

/**
 * Top-level error boundary: when the app fails to render, show a way out instead of a blank
 * page. Autosave pauses at once, so the document that failed is never written over its slot.
 */
export class CrashBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null, stack: '', busy: false, note: '' }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    pauseAutosave(true)
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    pauseAutosave(true)
    crashTest = false
    this.setState({ stack: info.componentStack ?? '' })
    console.error('FlowState could not render', error)
  }

  private startNew = async () => {
    this.setState({ busy: true })
    try {
      await recoverWithNewProject(
        `the app could not show it (${this.state.error?.message ?? 'error'})`,
      )
      this.setState({ error: null, stack: '', busy: false, note: '' })
    } catch (e) {
      this.setState({ busy: false, note: `Could not start a new project: ${String(e)}` })
    }
  }

  private download = async () => {
    const doc = useWorkspace.getState().doc
    try {
      await downloadRaw(doc, doc.name)
      this.setState({ note: 'Downloaded the project as it is now.' })
    } catch (e) {
      this.setState({ note: `Download failed: ${String(e)}` })
    }
  }

  override render() {
    const { error, stack, busy, note } = this.state
    if (!error)
      return (
        <>
          <CrashProbe />
          {this.props.children}
        </>
      )
    return (
      <div className="fs-crash" role="alert" data-testid="crash-screen">
        <div className="fs-crash-card">
          <h1>Something went wrong</h1>
          <p>
            FlowState could not show this project. Autosave is paused, so nothing has been
            overwritten. You can reload, or start a new project: the damaged one is kept aside under
            Open recent → Damaged sessions, where you can download or discard it.
          </p>
          <div className="fs-crash-actions">
            <button type="button" className="fsx-btn" onClick={() => window.location.reload()}>
              Reload
            </button>
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              disabled={busy}
              onClick={() => void this.startNew()}
            >
              Start a new project
            </button>
            <button type="button" className="fsx-btn" onClick={() => void this.download()}>
              Download the damaged project
            </button>
          </div>
          {note && <p role="status">{note}</p>}
          <details>
            <summary>Details</summary>
            <pre>
              {error.name}: {error.message}
              {stack}
            </pre>
          </details>
        </div>
      </div>
    )
  }
}
