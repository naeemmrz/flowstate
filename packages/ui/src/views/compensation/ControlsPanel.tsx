import { newId, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useMemo, useState } from 'react'
import { useRuntime } from '../../runtime'
import { matchControls } from './spillover'

/** Inline panel: pick the unstained and single-stain controls, then compute a spillover matrix. */
export function ControlsPanel({
  samples,
  groupId,
  onDone,
  onClose,
}: {
  samples: SampleDoc[]
  /** Group the computed matrix is listed under. */
  groupId?: string
  onDone: (compId: string) => void
  onClose: () => void
}) {
  const engine = useRuntime((s) => s.engine)
  const engineIds = useRuntime((s) => s.engineIds)
  const dispatch = useWorkspace((s) => s.dispatch)
  const guess = useMemo(() => matchControls(samples), [samples])
  const [unstained, setUnstained] = useState<string | null>(guess.unstained)
  const [picked, setPicked] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(guess.controls.map((c) => [c.sampleId, c.detector])),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const detectors = useMemo(() => {
    const first = samples.find((s) => s.params.some((p) => p.kind === 'fluor' || p.kind === 'mass'))
    return (first?.params ?? [])
      .filter((p) => p.kind === 'fluor' || p.kind === 'mass')
      .map((p) => p.name)
  }, [samples])

  const used = Object.entries(picked).filter(([id, d]) => d && id !== unstained)
  const compute = async () => {
    if (!engine) return
    setBusy(true)
    setError(null)
    try {
      const controls = used.map(([id, detector]) => ({
        sample: engineIds[id] as string,
        detector: detector as string,
      }))
      if (controls.some((c) => !c.sample))
        throw new Error('A selected control is not loaded in the engine yet')
      const spec = await engine.autoComp({
        controls,
        unstained: unstained ? (engineIds[unstained] ?? null) : null,
      })
      const id = newId()
      dispatch({
        type: 'addCompensation',
        comp: {
          id,
          name: `From controls (${new Date().toLocaleDateString()})`,
          spec,
          origin: 'controls',
          ...(groupId ? { groupId } : {}),
        },
      })
      onDone(id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Compute from controls" style={{ width: '100%' }}>
      <h3 className="fsx-h" style={{ marginTop: 0 }}>
        Compute from single-stain controls
      </h3>
      {samples.length < 2 ? (
        <p className="fsx-muted">
          Import an unstained control and one single-stain sample per detector first.
        </p>
      ) : (
        <table className="fsx-controls-table">
          <thead>
            <tr>
              <th>Sample</th>
              <th>Role</th>
              <th>Stained detector</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((s) => (
              <tr key={s.id}>
                <td>{s.name}</td>
                <td>
                  <select
                    className="fsx-select"
                    aria-label={`Role of ${s.name}`}
                    value={unstained === s.id ? 'unstained' : picked[s.id] ? 'single' : 'ignore'}
                    onChange={(e) => {
                      if (e.target.value === 'unstained') setUnstained(s.id)
                      else {
                        if (unstained === s.id) setUnstained(null)
                        setPicked({
                          ...picked,
                          [s.id]: e.target.value === 'single' ? (detectors[0] ?? null) : null,
                        })
                      }
                    }}
                  >
                    <option value="ignore">ignore</option>
                    <option value="unstained">unstained</option>
                    <option value="single">single stain</option>
                  </select>
                </td>
                <td>
                  {unstained !== s.id && picked[s.id] ? (
                    <select
                      className="fsx-select"
                      aria-label={`Detector of ${s.name}`}
                      value={picked[s.id] ?? ''}
                      onChange={(e) => setPicked({ ...picked, [s.id]: e.target.value })}
                    >
                      {detectors.map((d) => (
                        <option key={d}>{d}</option>
                      ))}
                    </select>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="fsx-toolbar" style={{ border: 0, padding: '8px 0 0' }}>
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={busy || used.length < 2 || !engine}
          onClick={() => void compute()}
        >
          {busy ? 'Computing…' : `Compute from ${used.length} controls`}
        </button>
        <button type="button" className="fsx-btn" onClick={onClose}>
          Cancel
        </button>
        {error && (
          <span className="fsx-error" role="alert">
            {error}
          </span>
        )}
        <span className="fsx-faint">
          Needs at least two single-stain controls; detectors are matched by name automatically.
        </span>
      </div>
    </section>
  )
}
