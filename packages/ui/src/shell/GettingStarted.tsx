import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Check, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { importFcsDialog } from '../project/commands'
import { useRuntime } from '../runtime'
import { exportStateAtom } from '../views/layout/atoms'
import {
  guideDismissedAtom,
  guideExportedAtom,
  guideReopenedAtom,
  type View,
  viewAtom,
} from './atoms'
import { openUserGuide } from './help'
import { openHelpAtom } from './ShortcutsDialog'

/**
 * Whether the card shows: on Workspace until dismissed (with data it shrinks to one line), or once
 * reopened from Help; never while files are importing.
 */
export function guideVisible(
  view: View,
  _nSamples: number,
  dismissed: boolean,
  reopened: boolean,
  importing = false,
) {
  return view === 'workspace' && !importing && (reopened || !dismissed)
}

/** Steps done so far: data, gates, a layout page, an export that finished. */
export function guideProgress(
  nSamples: number,
  gated: boolean,
  laidOut: boolean,
  exported = false,
): boolean[] {
  return [nSamples > 0, gated, laidOut, exported]
}

/** Always mounted (Stage): a finished export from the Layout editor ticks the card's Export step. */
export function ExportWatcher() {
  const exp = useAtomValue(exportStateAtom)
  const setExported = useSetAtom(guideExportedAtom)
  useEffect(() => {
    if (!exp.busy && !exp.error && exp.label === 'Export finished') setExported(true)
  }, [exp, setExported])
  return null
}

const NEED_DATA = 'Add data first'

/**
 * "Getting started" card on the Workspace: the four steps of a first analysis, each leading to its
 * view, ticked as they are done. Steps 2 to 4 wait for data. Once the project has samples the card
 * shrinks to one line with the next step; it stays until dismissed (Help brings it back).
 */
export function GettingStarted() {
  const view = useAtomValue(viewAtom)
  const setView = useSetAtom(viewAtom)
  const [dismissed, setDismissed] = useAtom(guideDismissedAtom)
  const [reopened, setReopened] = useAtom(guideReopenedAtom)
  const openHelp = useSetAtom(openHelpAtom)
  const nSamples = useWorkspace((s) => s.doc.sampleOrder.length)
  const gated = useWorkspace((s) =>
    Object.values(s.doc.groups).some((g) => Object.keys(g.gates).length > 0),
  )
  const laidOut = useWorkspace((s) => s.doc.layoutOrder.length > 0)
  const exported = useAtomValue(guideExportedAtom)
  const importing = useRuntime((s) => s.importing > 0)
  const [expanded, setExpanded] = useState(false)
  if (!guideVisible(view, nSamples, dismissed, reopened, importing)) return null
  const close = () => {
    setDismissed(true)
    setReopened(false)
  }
  const hasData = nSamples > 0
  const done = guideProgress(nSamples, gated, laidOut, exported)
  const full = !hasData || reopened || expanded
  const link = (label: string, go: () => void, testId?: string) => (
    <button
      type="button"
      className="fs-gs-link"
      data-testid={testId}
      aria-disabled={hasData ? undefined : true}
      data-tip={hasData ? undefined : NEED_DATA}
      onClick={() => {
        if (hasData) go()
      }}
    >
      {label}
    </button>
  )
  const steps: [string, React.ReactNode][] = [
    [
      'Add data',
      <>
        <button type="button" className="fs-gs-link" onClick={() => void importFcsDialog()}>
          Import FCS files
        </button>
        {!hasData && (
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
    ],
    ['Gating', link('draw gates on plots', () => setView('gating'), 'gs-gating')],
    ['Layout', link('arrange plots into a figure', () => setView('layout'), 'gs-layout')],
    [
      'Export',
      <>
        from the Layout editor (PDF, PNG, SVG) or the{' '}
        {link('Table editor', () => setView('tables'), 'gs-tables')} (CSV)
      </>,
    ],
  ]
  const next = done.findIndex((d) => !d)
  const x = (
    <button type="button" className="fs-gs-x" aria-label="Dismiss getting started" onClick={close}>
      <X size={14} />
    </button>
  )
  if (!full) {
    const nDone = done.filter(Boolean).length
    const step = steps[next]
    return (
      <aside
        className="fs-gs fs-gs-compact"
        aria-label="Getting started"
        data-testid="getting-started"
        data-compact
      >
        <header>
          <h2>Getting started</h2>
          <span className="fs-gs-count">{nDone} of 4 done</span>
          <button
            type="button"
            className="fs-gs-link"
            aria-expanded={false}
            data-testid="gs-expand"
            onClick={() => setExpanded(true)}
          >
            Show steps
          </button>
          {x}
        </header>
        {step && (
          <p className="fs-gs-next">
            Next: <strong>{step[0]}</strong> {step[1]}
          </p>
        )}
      </aside>
    )
  }
  return (
    <aside className="fs-gs" aria-label="Getting started" data-testid="getting-started">
      <header>
        <h2>Getting started</h2>
        {hasData && !reopened && (
          <button
            type="button"
            className="fs-gs-link fs-gs-less"
            aria-expanded
            onClick={() => setExpanded(false)}
          >
            Fewer
          </button>
        )}
        {x}
      </header>
      <ol>
        {steps.map(([title, body], i) => (
          <li key={title} data-done={done[i] || undefined} data-next={i === next || undefined}>
            <span className="fs-gs-num" aria-hidden="true">
              {done[i] ? <Check size={11} /> : i + 1}
            </span>
            <span className="fs-gs-body">
              <strong>{title}</strong> {body}
              {done[i] && <span className="fs-sr-only"> (done)</span>}
            </span>
          </li>
        ))}
      </ol>
      {!hasData && (
        <p className="fs-gs-wait" data-testid="gs-need-data">
          Steps 2 to 4 open once there is data.
        </p>
      )}
      <footer>
        <button type="button" className="fs-gs-link" onClick={() => openHelp('keys')}>
          Keyboard shortcuts
        </button>
        <button type="button" className="fs-gs-link" onClick={() => openHelp('guide')}>
          Concepts
        </button>
        <button type="button" className="fs-gs-link" onClick={openUserGuide}>
          User guide (online)
        </button>
        <span className="fs-gs-hint">Reopen from Help</span>
      </footer>
    </aside>
  )
}
