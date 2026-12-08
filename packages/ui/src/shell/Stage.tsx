import { useAtom, useAtomValue } from 'jotai'
import { PanelLeft, PanelRight } from 'lucide-react'
import type { CSSProperties } from 'react'
import { AnalysisView } from '../views/analysis/AnalysisView'
import { CompensationView } from '../views/compensation/CompensationView'
import { GatingView } from '../views/gating/GatingView'
import { LayoutView } from '../views/layout/LayoutView'
import { QcView } from '../views/qc/QcView'
import { TablesView } from '../views/tables/TablesView'
import { WorkspaceView } from '../views/workspace/WorkspaceView'
import { AboutView } from './AboutView'
import { leftDefault, leftWidthsAtom, narrowAtom, overlayAtom, type View, viewAtom } from './atoms'
import { ExportWatcher } from './GettingStarted'
import { useInspectorAvailable } from './Inspector'
import { PanelResizer } from './PanelResizer'
import { SettingsView } from './SettingsView'

export const viewTitles: Record<View, string> = {
  workspace: 'Workspace',
  gating: 'Gating',
  layout: 'Layout editor',
  tables: 'Table editor',
  compensation: 'Compensation & transforms',
  analysis: 'Advanced analysis',
  qc: 'QC & CyTOF',
  settings: 'Settings',
  about: 'About',
}

/** Names of the views' left panels (the toggle that opens one in a narrow window). */
const leftTitles: Partial<Record<View, string>> = {
  workspace: 'Groups',
  gating: 'Samples and populations',
  compensation: 'Matrices',
  tables: 'Tables',
  layout: 'Pages',
  qc: 'Samples',
}

function Body({ view }: { view: View }) {
  switch (view) {
    case 'workspace':
      return <WorkspaceView />
    case 'gating':
      return <GatingView />
    case 'layout':
      return <LayoutView />
    case 'tables':
      return <TablesView />
    case 'compensation':
      return <CompensationView />
    case 'analysis':
      return <AnalysisView />
    case 'qc':
      return <QcView />
    case 'about':
      return <AboutView />
    default:
      return <SettingsView />
  }
}

export function Stage() {
  const view = useAtomValue(viewAtom)
  const [lefts, setLefts] = useAtom(leftWidthsAtom)
  const dflt = leftDefault(view, typeof window === 'undefined' ? 0 : window.innerWidth)
  const narrow = useAtomValue(narrowAtom)
  const [overlay, setOverlay] = useAtom(overlayAtom)
  const inspector = useInspectorAvailable()
  const savedW = dflt === undefined ? undefined : (lefts[view] ?? dflt)
  // a narrow window keeps the stage for the view: the left panel opens over it on demand
  const leftW = narrow && savedW !== undefined ? 0 : savedW
  const overlayW = Math.max(savedW || dflt || 240, 240)
  const toggle = (which: 'left' | 'inspector') => setOverlay((o) => (o === which ? null : which))
  return (
    <main id="fs-main" className="fs-stage" aria-label={viewTitles[view]} tabIndex={-1}>
      <header className="fs-stage-head">
        {/* About carries its own h1 ("FlowState"). */}
        {view === 'about' ? (
          <span className="fs-stage-title">{viewTitles[view]}</span>
        ) : (
          <h1 className="fs-stage-title">{viewTitles[view]}</h1>
        )}
        {narrow && (
          <div className="fs-stage-toggles">
            {savedW !== undefined && (
              <button
                type="button"
                className="fs-stage-toggle"
                data-overlay-toggle
                aria-expanded={overlay === 'left'}
                data-tip={`Show ${leftTitles[view]?.toLowerCase()}`}
                onClick={() => toggle('left')}
              >
                <PanelLeft size={15} />
                {leftTitles[view]}
              </button>
            )}
            {inspector && (
              <button
                type="button"
                className="fs-stage-toggle"
                data-overlay-toggle
                aria-expanded={overlay === 'inspector'}
                data-tip="Show the inspector"
                onClick={() => toggle('inspector')}
              >
                Inspector
                <PanelRight size={15} />
              </button>
            )}
          </div>
        )}
      </header>
      <div
        className={
          narrow && savedW !== undefined
            ? `fs-stage-body fs-has-left${overlay === 'left' ? ' fs-left-open' : ''}`
            : 'fs-stage-body'
        }
        style={
          leftW === undefined
            ? undefined
            : ({
                '--fs-left-w': `${leftW}px`,
                '--fs-left-overlay-w': `${overlayW}px`,
              } as CSSProperties)
        }
      >
        <Body view={view} />
        <ExportWatcher />
        {!narrow && leftW !== undefined && dflt !== undefined && (
          <PanelResizer
            side="left"
            width={leftW}
            min={140}
            max={560}
            collapseBelow={90}
            reset={dflt}
            onChange={(w) => setLefts({ [view]: w })}
            label="Resize left panel"
            style={{ left: leftW - 3, bottom: 0 }}
          />
        )}
      </div>
    </main>
  )
}
