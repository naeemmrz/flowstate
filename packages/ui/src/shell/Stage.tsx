import { useAtom, useAtomValue } from 'jotai'
import type { CSSProperties } from 'react'
import { AnalysisView } from '../views/analysis/AnalysisView'
import { CompensationView } from '../views/compensation/CompensationView'
import { GatingView } from '../views/gating/GatingView'
import { LayoutView } from '../views/layout/LayoutView'
import { QcView } from '../views/qc/QcView'
import { TablesView } from '../views/tables/TablesView'
import { WorkspaceView } from '../views/workspace/WorkspaceView'
import { AboutView } from './AboutView'
import { LEFT_DEFAULTS, leftWidthsAtom, type View, viewAtom } from './atoms'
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
  const dflt = LEFT_DEFAULTS[view]
  const leftW = dflt === undefined ? undefined : (lefts[view] ?? dflt)
  return (
    <main id="fs-main" className="fs-stage" aria-label={viewTitles[view]} tabIndex={-1}>
      <header className="fs-stage-head">
        {/* About carries its own h1 ("FlowState"). */}
        {view === 'about' ? (
          <span className="fs-stage-title">{viewTitles[view]}</span>
        ) : (
          <h1 className="fs-stage-title">{viewTitles[view]}</h1>
        )}
      </header>
      <div
        className="fs-stage-body"
        style={leftW === undefined ? undefined : ({ '--fs-left-w': `${leftW}px` } as CSSProperties)}
      >
        <Body view={view} />
        {leftW !== undefined && dflt !== undefined && (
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
