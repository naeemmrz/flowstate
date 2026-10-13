import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import '../../project/ui.css'
import { selectedSampleAtom } from '../../shell/atoms'
import { compTabAtom, selectedCompAtom } from './state'

export function CompensationInspector() {
  const doc = useWorkspace((s) => s.doc)
  const tab = useAtomValue(compTabAtom)
  const compId = useAtomValue(selectedCompAtom)
  const sampleId = useAtomValue(selectedSampleAtom)
  const comp = compId ? doc.compensations[compId] : undefined
  const sample = sampleId ? doc.samples[sampleId] : undefined

  if (tab === 'transforms') {
    return (
      <>
        <h3 className="fsx-h" style={{ marginTop: 0 }}>
          Transforms
        </h3>
        <p className="fsx-muted">
          Logicle and biexponential show negative populations; arcsinh suits mass cytometry
          (cofactor 5). Changing a transform never moves existing gates in the data: gate geometry
          is stored in scale space, so adjust gates after a big change.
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
  if (!comp) return <p className="fsx-faint">Select a matrix to see where it is used.</p>
  const users = Object.values(doc.samples).filter((s) => s.compensationId === comp.id)
  return (
    <>
      <h3 className="fsx-h" style={{ marginTop: 0 }}>
        Matrix
      </h3>
      <dl className="fsx-kv">
        <dt>Name</dt>
        <dd>{comp.name}</dd>
        <dt>Origin</dt>
        <dd>{comp.origin}</dd>
        <dt>Detectors</dt>
        <dd className="fs-num">{comp.spec.detectors.length}</dd>
      </dl>
      <h3 className="fsx-h">Applied to</h3>
      {users.length === 0 ? (
        <p className="fsx-faint">No samples use this matrix yet.</p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 16 }}>
          {users.map((s) => (
            <li key={s.id}>{s.name}</li>
          ))}
        </ul>
      )}
    </>
  )
}
