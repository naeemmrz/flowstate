import { newId, useWorkspace, type WorkspaceDoc } from '@flowstate/state'
import { useMemo, useState } from 'react'
import { useRuntime } from '../../runtime'
import { looksLikeControls } from '../workspace/groupRules'
import { groupLabel } from '../workspace/samples'
import { controlsName, groupSamples } from './groups'
import { inParamOrder, matchControls } from './spillover'

/** The group holding the controls: the current one when it looks like controls, else one marked or named so. */
export function controlsGroup(doc: WorkspaceDoc, current: string): string {
  const withSamples = doc.groupOrder.filter((g) => groupSamples(doc, g).length > 0)
  const looks = (g: string) =>
    !!doc.groups[g]?.controls || looksLikeControls(doc.groups[g]?.name ?? '', groupSamples(doc, g))
  if (looks(current)) return current
  return withSamples.find((g) => doc.groups[g]?.controls) ?? withSamples.find(looks) ?? current
}

/** Inline panel: pick the unstained and single-stain controls, then compute a spillover matrix. */
export function ControlsPanel({
  groupId,
  onDone,
  onClose,
}: {
  /** Group shown in the compensation view; the controls group is preselected from it. */
  groupId: string
  /** Called with the new matrix and the group its controls came from. */
  onDone: (compId: string, source: string) => void
  onClose: () => void
}) {
  const engine = useRuntime((s) => s.engine)
  const engineIds = useRuntime((s) => s.engineIds)
  const dispatch = useWorkspace((s) => s.dispatch)
  const doc = useWorkspace((s) => s.doc)
  const names = doc.compensations
  const [source, setSource] = useState(() => controlsGroup(doc, groupId))
  const samples = useMemo(() => groupSamples(doc, source), [doc, source])
  const guess = useMemo(() => matchControls(samples), [samples])
  const [unstained, setUnstained] = useState<string | null>(guess.unstained)
  const [picked, setPicked] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(guess.controls.map((c) => [c.sampleId, c.detector])),
  )
  // Another controls group: start again from its guesses.
  const [seen, setSeen] = useState(source)
  if (seen !== source) {
    setSeen(source)
    setUnstained(guess.unstained)
    setPicked(Object.fromEntries(guess.controls.map((c) => [c.sampleId, c.detector])))
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const detectors = useMemo(() => {
    const first = samples.find((s) => s.params.some((p) => p.kind === 'fluor' || p.kind === 'mass'))
    return (first?.params ?? [])
      .filter((p) => p.kind === 'fluor' || p.kind === 'mass')
      .map((p) => p.name)
  }, [samples])

  const used = Object.entries(picked).filter(([id, d]) => d && id !== unstained)
  const nameOf = (id: string) => samples.find((s) => s.id === id)?.name ?? id
  // Each detector needs exactly one control; two controls for one detector leave another unmeasured.
  const duplicate = (() => {
    const by = new Map<string, string[]>()
    for (const [id, d] of used) by.set(d as string, [...(by.get(d as string) ?? []), nameOf(id)])
    const hit = [...by].find(([, ids]) => ids.length > 1)
    return hit
      ? `${hit[0]} is picked for ${hit[1].join(' and ')}; each detector needs exactly one single-stain control`
      : null
  })()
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
      const raw = await engine.autoComp({
        controls,
        unstained: unstained ? (engineIds[unstained] ?? null) : null,
      })
      const { controls: report, ...rawSpec } = raw
      // Rows and columns in acquisition order, not in the order of the control files.
      const spec = inParamOrder(rawSpec, samples[0]?.params.map((p) => p.name) ?? [])
      const fromControls = report
        ? {
            unstained: unstained ? nameOf(unstained) : null,
            controls: report.map((r, i) => ({
              sample: nameOf(used[i]?.[0] ?? ''),
              detector: r.detector,
              events: r.events,
              saturated: r.saturated,
              positive: r.positive,
              negative: r.negative,
              posMedian: r.pos_median,
              negMedian: r.neg_median,
            })),
          }
        : undefined
      const id = newId()
      const key = `controls:${id}`
      dispatch(
        {
          type: 'addCompensation',
          comp: {
            id,
            name: controlsName(Object.values(names).map((c) => c.name)),
            spec,
            origin: 'controls',
            groupId: source,
            ...(fromControls ? { fromControls } : {}),
          },
        },
        key,
        { label: 'Compute matrix from controls' },
      )
      // Most of the group used as controls: mark it, so runs and exports leave it out.
      const usedCount = used.length + (unstained ? 1 : 0)
      if (!doc.groups[source]?.controls && usedCount * 2 >= samples.length)
        dispatch({ type: 'setGroupOptions', id: source, controls: true }, key)
      onDone(id, source)
    } catch (e) {
      setError(friendly(e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Compute from controls" style={{ width: '100%' }}>
      <div className="fsx-toolbar" style={{ border: 0, padding: '0 0 6px' }}>
        <h3 className="fsx-h" style={{ margin: 0 }}>
          Compute from single-stain controls
        </h3>
        <label className="fsx-muted">
          Controls in{' '}
          <select
            className="fsx-select"
            aria-label="Group with the controls"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            {doc.groupOrder
              .filter((g) => groupSamples(doc, g).length > 0)
              .map((g) => (
                <option key={g} value={g}>
                  {groupLabel(doc.groups[g]?.name ?? g)}
                </option>
              ))}
          </select>
        </label>
      </div>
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
          disabled={busy || used.length < 2 || !engine || !!duplicate}
          onClick={() => void compute()}
        >
          {busy ? 'Computing…' : `Compute from ${used.length} controls`}
        </button>
        <button type="button" className="fsx-btn" onClick={onClose}>
          Cancel
        </button>
        {(duplicate ?? error) && (
          <span className="fsx-error" role="alert">
            {duplicate ?? error}
          </span>
        )}
        <span className="fsx-faint">
          Needs at least two single-stain controls; detectors are matched by name automatically.
          Each control is split into negative and positive events on its own detector (saturated
          events left out); with an unstained control, its medians are the negatives. The Inspector
          lists the events each control gave.
        </span>
      </div>
    </section>
  )
}

/** Engine messages in the words of the panel. */
function friendly(msg: string): string {
  const m = /control for detector "?([^"]+?)"? has too few events/.exec(msg)
  if (m)
    return `The control for ${m[1]} has too few events, or no clear positive population, to measure its spillover.`
  if (/singular/i.test(msg))
    return 'The controls do not give an invertible matrix: check that each control is stained for the detector picked for it.'
  if (/no controls/i.test(msg)) return 'Pick at least two single-stain controls.'
  if (/not a column|missing/i.test(msg))
    return `A picked detector is missing from one of the controls (${msg.replace(/^.*?:\s*/, '')}).`
  return `Could not compute the matrix: ${msg}`
}
