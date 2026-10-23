import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Check, X } from 'lucide-react'
import { importFcsDialog } from '../project/commands'
import { useRuntime } from '../runtime'
import { guideDismissedAtom, guideReopenedAtom, type View, viewAtom } from './atoms'
import { openUserGuide } from './help'
import { shortcutsOpenAtom } from './ShortcutsDialog'

/** Whether the card shows: an empty project until dismissed, any project once reopened from Help. */
export function guideVisible(
  view: View,
  nSamples: number,
  dismissed: boolean,
  reopened: boolean,
  importing = false,
) {
  return view === 'workspace' && !importing && (reopened || (nSamples === 0 && !dismissed))
}

/**
 * Compact "Getting started" card on the Workspace: the four steps of a first analysis, each
 * leading to its view. Quiet for returning users (hidden once the project has samples).
 */
export function GettingStarted() {
  const view = useAtomValue(viewAtom)
  const setView = useSetAtom(viewAtom)
  const [dismissed, setDismissed] = useAtom(guideDismissedAtom)
  const [reopened, setReopened] = useAtom(guideReopenedAtom)
  const setShortcuts = useSetAtom(shortcutsOpenAtom)
  const nSamples = useWorkspace((s) => s.doc.sampleOrder.length)
  const gated = useWorkspace((s) =>
    Object.values(s.doc.groups).some((g) => Object.keys(g.gates).length > 0),
  )
  const laidOut = useWorkspace((s) => s.doc.layoutOrder.length > 0)
  const importing = useRuntime((s) => s.importing > 0)
  if (!guideVisible(view, nSamples, dismissed, reopened, importing)) return null
  const close = () => {
    setDismissed(true)
    setReopened(false)
  }
  const done = [nSamples > 0, gated, laidOut, false]
  const step = (i: number, title: string, body: React.ReactNode) => (
    <li key={title} data-done={done[i] || undefined}>
      <span className="fs-gs-num" aria-hidden="true">
        {done[i] ? <Check size={11} /> : i + 1}
      </span>
      <span className="fs-gs-body">
        <strong>{title}</strong> {body}
      </span>
    </li>
  )
  return (
    <aside className="fs-gs" aria-label="Getting started" data-testid="getting-started">
      <header>
        <h2>Getting started</h2>
        <button
          type="button"
          className="fs-gs-x"
          aria-label="Dismiss getting started"
          onClick={close}
        >
          <X size={14} />
        </button>
      </header>
      <ol>
        {step(
          0,
          'Add data',
          <>
            <button type="button" className="fs-gs-link" onClick={() => void importFcsDialog()}>
              Import FCS files
            </button>
            {nSamples === 0 && (
              <>
                {' or '}
                <button
                  type="button"
                  className="fs-gs-link"
                  data-testid="gs-sample"
                  onClick={() =>
                    document.querySelector<HTMLElement>('[data-testid="load-samples"]')?.click()
                  }
                >
                  try sample data
                </button>
              </>
            )}
          </>,
        )}
        {step(
          1,
          'Gating',
          <button type="button" className="fs-gs-link" onClick={() => setView('gating')}>
            draw gates on plots
          </button>,
        )}
        {step(
          2,
          'Layout',
          <button type="button" className="fs-gs-link" onClick={() => setView('layout')}>
            arrange plots into a figure
          </button>,
        )}
        {step(
          3,
          'Export',
          <>
            from the Layout editor (PDF, PNG, SVG) or the{' '}
            <button type="button" className="fs-gs-link" onClick={() => setView('tables')}>
              Table editor
            </button>{' '}
            (CSV)
          </>,
        )}
      </ol>
      <footer>
        <button type="button" className="fs-gs-link" onClick={() => setShortcuts(true)}>
          Keyboard shortcuts
        </button>
        <button type="button" className="fs-gs-link" onClick={openUserGuide}>
          User guide
        </button>
        <span className="fs-gs-hint">Reopen from Help</span>
      </footer>
    </aside>
  )
}
