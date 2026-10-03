import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { inspectorOpenAtom, viewAtom } from './atoms'

/** Contextual properties for the current selection. The one place settings live. */
export function Inspector() {
  const open = useAtomValue(inspectorOpenAtom)
  const view = useAtomValue(viewAtom)
  const doc = useWorkspace((s) => s.doc)
  if (!open) return null
  return (
    <aside className="fs-inspector" aria-label="Inspector">
      <header className="fs-panel-header">Inspector</header>
      <dl className="fs-props">
        <dt>Workspace</dt>
        <dd>{doc.name}</dd>
        <dt>View</dt>
        <dd>{view}</dd>
        <dt>Revision</dt>
        <dd className="fs-num">{doc.rev}</dd>
      </dl>
      <p className="fs-hint">Select a sample, gate or plot and its properties appear here.</p>
    </aside>
  )
}
