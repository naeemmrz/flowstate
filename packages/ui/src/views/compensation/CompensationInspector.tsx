import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { Trash2 } from 'lucide-react'
import '../../project/ui.css'
import { selectedSampleAtom } from '../../shell/atoms'
import { deleteMatrix } from './actions'
import { canDeleteComp } from './groups'
import { compRemovedAtom, compSummaryAtom, compTabAtom, selectedCompAtom } from './state'

const ORIGIN: Record<string, string> = {
  acquisition: 'Read from the FCS file',
  manual: 'Edited',
  import: 'Imported',
  controls: 'Single-stain controls',
}

export function CompensationInspector() {
  const doc = useWorkspace((s) => s.doc)
  const tab = useAtomValue(compTabAtom)
  const summary = useAtomValue(compSummaryAtom)
  const removed = useAtomValue(compRemovedAtom)
  const sampleId = useAtomValue(selectedSampleAtom)
  const sample = sampleId ? doc.samples[sampleId] : undefined
  const compId = useAtomValue(selectedCompAtom)
  const comp = compId ? doc.compensations[compId] : undefined

  if (tab === 'transforms') {
    return (
      <>
        <h3 className="fsx-h" style={{ marginTop: 0 }}>
          Transforms
        </h3>
        <p className="fsx-muted">
          Logicle and biexponential show negative populations; arcsinh suits mass cytometry
          (cofactor 5). Existing gates keep selecting the same events: each keeps the scale it was
          drawn on. Change a scale from a plot’s axis menu in Gating to convert that plot’s gates to
          it.
        </p>
        <dl className="fsx-kv">
          <dt>Workspace defaults</dt>
          <dd className="fs-num">{Object.keys(doc.transformDefaults).length}</dd>
          <dt>Sample overrides</dt>
          <dd className="fs-num">{sample ? Object.keys(sample.transforms).length : 0}</dd>
        </dl>
      </>
    )
  }
  const removedNote = removed.length > 0 && (
    <p className="fsx-faint fsx-comp-insp-note" data-testid="inspector-removed">
      The spillover matrix from the file was removed from {removed.join(', ')}. The FCS keywords
      still hold it: “Restore from file” in the Compensation view reads it again.
    </p>
  )
  if (!summary)
    return removedNote || <p className="fsx-faint">Select a group to see its compensation.</p>
  return (
    <>
      <h3 className="fsx-h" style={{ marginTop: 0 }}>
        Matrix
      </h3>
      <dl className="fsx-kv">
        <dt>Name</dt>
        <dd className="fsx-comp-insp-name">{summary.name}</dd>
        <dt>Origin</dt>
        <dd>{ORIGIN[summary.origin] ?? summary.origin}</dd>
        <dt>Detectors</dt>
        <dd className="fs-num">{summary.detectors}</dd>
      </dl>
      {summary.identity && (
        <p className="fsx-faint fsx-comp-insp-note" data-testid="inspector-identity">
          Identity matrix: compensation changes nothing (every value off the diagonal is 0).
        </p>
      )}
      <h3 className="fsx-h">Applied to</h3>
      {summary.users.length === 0 ? (
        <p className="fsx-faint">No samples use this matrix yet.</p>
      ) : (
        <ul className="fsx-comp-insp-users">
          {summary.users.map((u) => (
            <li key={u}>{u}</li>
          ))}
        </ul>
      )}
      {canDeleteComp(comp) ? (
        <button
          type="button"
          className="fsx-btn fsx-btn-danger"
          style={{ marginTop: 12 }}
          title="Delete this matrix (samples using it go back to the spillover matrix from the file)"
          onClick={() => void deleteMatrix(comp.id)}
        >
          <Trash2 size={14} /> Delete matrix
        </button>
      ) : (
        summary.origin === 'acquisition' && (
          <p className="fsx-faint fsx-comp-insp-note">
            This is the spillover matrix stored in the FCS file. Use the bin beside it in the list
            to remove it from the samples (Undo or “Restore from file” brings it back).
          </p>
        )
      )}
      {removedNote}
    </>
  )
}
