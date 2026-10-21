import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { AnalysisInspector } from '../views/analysis/AnalysisInspector'
import { CompensationInspector } from '../views/compensation/CompensationInspector'
import { GatingInspector } from '../views/gating/GatingInspector'
import { LayoutInspector } from '../views/layout/LayoutInspector'
import { QcInspector } from '../views/qc/QcInspector'
import { TablesInspector } from '../views/tables/TablesInspector'
import { WorkspaceInspector } from '../views/workspace/WorkspaceInspector'
import {
  inspectorOpenAtom,
  inspectorWidthAtom,
  narrowAtom,
  overlayAtom,
  type View,
  viewAtom,
} from './atoms'
import { PanelResizer } from './PanelResizer'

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

/** Whether the inspector column shows: open, and the view has something to inspect. */
export function useInspectorShown(): boolean {
  const open = useAtomValue(inspectorOpenAtom)
  const narrow = useAtomValue(narrowAtom)
  const overlay = useAtomValue(overlayAtom)
  const available = useInspectorAvailable()
  return available && (narrow ? overlay === 'inspector' : open)
}

/** Whether the current view has something to inspect. */
export function useInspectorAvailable(): boolean {
  const view = useAtomValue(viewAtom)
  const nSamples = useWorkspace((s) => s.doc.sampleOrder.length)
  const nTables = useWorkspace((s) => s.doc.tableOrder.length)
  const nLayouts = useWorkspace((s) => s.doc.layoutOrder.length)
  const nRuns = useWorkspace(
    (s) => s.doc.stepOrder.filter((id) => s.doc.steps[id]?.kind === 'analysis').length,
  )
  if (view === 'settings' || view === 'about') return false
  if (nSamples === 0) return false
  if (view === 'tables') return nTables > 0
  if (view === 'layout') return nLayouts > 0
  if (view === 'analysis') return nRuns > 0
  return true
}

/** Contextual properties for the current selection. The one place settings live. */
export function Inspector() {
  const shown = useInspectorShown()
  const view = useAtomValue(viewAtom)
  const [width, setWidth] = useAtom(inspectorWidthAtom)
  const narrow = useAtomValue(narrowAtom)
  if (!shown) return null
  return (
    <aside
      className={narrow ? 'fs-inspector fs-overlay-panel' : 'fs-inspector'}
      aria-label="Inspector"
    >
      <header className="fs-panel-header">Inspector</header>
      <div className="fs-inspector-body">
        <Content view={view} />
      </div>
      {/* Inside the landmark; positioned against the shell. */}
      <PanelResizer
        side="right"
        width={width}
        onChange={setWidth}
        label="Resize right panel"
        style={{ right: width - 3 }}
      />
    </aside>
  )
}
