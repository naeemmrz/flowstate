import { useAtomValue } from 'jotai'
import { AnalysisView } from '../views/analysis/AnalysisView'
import { CompensationView } from '../views/compensation/CompensationView'
import { GatingView } from '../views/gating/GatingView'
import { LayoutView } from '../views/layout/LayoutView'
import { QcView } from '../views/qc/QcView'
import { TablesView } from '../views/tables/TablesView'
import { WorkspaceView } from '../views/workspace/WorkspaceView'
import { type View, viewAtom } from './atoms'

export const viewTitles: Record<View, string> = {
  workspace: 'Workspace',
  gating: 'Gating',
  layout: 'Layout editor',
  tables: 'Table editor',
  compensation: 'Compensation & transforms',
  analysis: 'Advanced analysis',
  qc: 'QC & CyTOF',
  settings: 'Settings',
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
    default:
      return (
        <div className="fs-empty">
          <h2>{viewTitles[view]}</h2>
          <p>Coming in a later milestone.</p>
        </div>
      )
  }
}

export function Stage() {
  const view = useAtomValue(viewAtom)
  return (
    <main className="fs-stage" aria-label={viewTitles[view]}>
      <header className="fs-stage-tabs">
        <span className="fs-tab fs-tab-active">{viewTitles[view]}</span>
      </header>
      <div className="fs-stage-body">
        <Body view={view} />
      </div>
    </main>
  )
}
