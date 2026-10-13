import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { AnalysisInspector } from '../views/analysis/AnalysisInspector'
import { CompensationInspector } from '../views/compensation/CompensationInspector'
import { GatingInspector } from '../views/gating/GatingInspector'
import { LayoutInspector } from '../views/layout/LayoutInspector'
import { QcInspector } from '../views/qc/QcInspector'
import { TablesInspector } from '../views/tables/TablesInspector'
import { WorkspaceInspector } from '../views/workspace/WorkspaceInspector'
import { inspectorOpenAtom, type View, viewAtom } from './atoms'

function Content({ view }: { view: View }) {
  switch (view) {
    case 'workspace':
      return <WorkspaceInspector />
    case 'gating':
      return <GatingInspector />
    case 'compensation':
      return <CompensationInspector />
    case 'tables':
      return <TablesInspector />
    case 'layout':
      return <LayoutInspector />
    case 'analysis':
      return <AnalysisInspector />
    case 'qc':
      return <QcInspector />
    default:
      return null
  }
}

/** Contextual properties for the current selection. The one place settings live. */
export function Inspector() {
  const open = useAtomValue(inspectorOpenAtom)
  const view = useAtomValue(viewAtom)
  const name = useWorkspace((s) => s.doc.name)
  if (!open) return null
  return (
    <aside className="fs-inspector" aria-label="Inspector">
      <header className="fs-panel-header">Inspector</header>
      <div className="fs-inspector-body">
        <Content view={view} />
      </div>
      <footer className="fs-inspector-foot">{name}</footer>
    </aside>
  )
}
