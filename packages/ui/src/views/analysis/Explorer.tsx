import type { Dim } from '@flowstate/schemas'
import { newId, useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { useMemo, useState } from 'react'
import {
  selectedGateAtom,
  selectedPopAtom,
  selectedSampleAtom,
  toastAtom,
  viewAtom,
} from '../../shell/atoms'
import { clusterSelectedAtom } from './atoms'
import { ClusterBars } from './ClusterBars'
import { Compare } from './Compare'
import { EmbeddingPlot } from './EmbeddingPlot'
import { FlowSomTree } from './FlowSomTree'
import { Heatmap } from './Heatmap'
import { clusterGates, clusterSummary, kindMeta, populationOptions, stepKind } from './lib'
import type { Run } from './useRuns'

/** Results of one run: embedding with selection to gates, cluster heatmap, sizes, tree, per-sample frequencies. */
export function Explorer({ run, allRuns }: { run: Run; allRuns: Run[] }) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [clusterSel, setClusterSel] = useAtom(clusterSelectedAtom)
  const setToast = useSetAtom(toastAtom)
  const setView = useSetAtom(viewAtom)
  const setSelSample = useSetAtom(selectedSampleAtom)
  const setSelPop = useSetAtom(selectedPopAtom)
  const setSelGate = useSetAtom(selectedGateAtom)
  const [parent, setParent] = useState<string | null>(null)
  const [madeIds, setMadeIds] = useState<string[]>([])

  const kind = stepKind(run.step)
  const summary = clusterSummary(run.result ?? undefined)
  const clusterColumn = run.columns?.cluster ?? null
  const markers = (run.step.request as { params?: Dim[] }).params?.map((d) => d.param) ?? []

  const derived = useMemo(() => {
    const s = new Set<string>()
    for (const id of doc.stepOrder) for (const c of doc.steps[id]?.columns ?? []) s.add(c)
    return s
  }, [doc.stepOrder, doc.steps])
  const clusterColumns = useMemo(() => {
    const s = new Set<string>(['Barcode'])
    for (const r of allRuns) if (r.columns?.cluster) s.add(r.columns.cluster)
    return s
  }, [allRuns])

  const sampleIds = run.step.sampleIds.filter((id) => doc.samples[id])
  const refId = sampleIds[0] ?? ''
  const group = doc.groups[doc.samples[refId]?.groupId ?? '']
  const popOpts = populationOptions(group)
  const gating = (gateId: string | undefined) => {
    setSelSample(refId)
    if (gateId) {
      setSelPop(gateId)
      setSelGate(gateId)
    }
    setView('gating')
  }

  const makeGates = (only?: number[]) => {
    if (!summary || !clusterColumn || !group) return
    const gates = clusterGates({
      column: clusterColumn,
      runName: run.step.name,
      n: summary.n,
      parent,
      existingNames: Object.values(group.gates)
        .filter((g) => g.parent === parent)
        .map((g) => g.name),
      makeId: newId,
      ...(only ? { only } : {}),
    })
    dispatch({ type: 'addGates', groupId: group.id, gates })
    setMadeIds(gates.map((g) => g.id))
    setToast({
      id: Date.now(),
      text: `${gates.length} cluster gate${gates.length === 1 ? '' : 's'} created. Find them in the Gating view.`,
    })
  }

  if (run.status !== 'ready' || !run.result || !kind) {
    return (
      <section className="fs-an-section" aria-label="Results">
        <p className="fs-hint">
          {run.status === 'error'
            ? `This run failed: ${run.error ?? 'unknown error'}`
            : 'Waiting for the run to finish…'}
        </p>
      </section>
    )
  }

  const meta = kindMeta(kind)
  return (
    <section className="fs-an-explorer" aria-label={`Results of ${run.step.name}`}>
      <header className="fs-an-sechead">
        <h2>{run.step.name}</h2>
        <span className="fs-an-muted">
          {meta.title} · {run.result.n_used.toLocaleString()} events · {sampleIds.length} sample
          {sampleIds.length === 1 ? '' : 's'}
        </span>
      </header>

      <div className="fs-an-grid">
        <EmbeddingPlot run={run} derived={derived} clusterColumns={clusterColumns} />

        <div className="fs-an-side">
          {clusterColumn && summary && (
            <section className="fs-an-section" aria-label="Gates from clusters">
              <header className="fs-an-sechead">
                <h3>Gates from clusters</h3>
              </header>
              <label className="fs-an-field-inline">
                <span>Inside</span>
                <select
                  className="fs-an-select"
                  aria-label="Parent population for cluster gates"
                  value={parent ?? ''}
                  onChange={(e) => setParent(e.target.value || null)}
                >
                  {popOpts.map((o) => (
                    <option key={o.id ?? 'all'} value={o.id ?? ''}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="fs-an-rowbtns">
                <button
                  type="button"
                  className="fs-an-btn fs-an-btn-primary"
                  onClick={() => makeGates()}
                >
                  Make gates from clusters
                </button>
                <button
                  type="button"
                  className="fs-an-btn"
                  disabled={clusterSel === null}
                  onClick={() => clusterSel !== null && makeGates([clusterSel])}
                >
                  {clusterSel === null ? 'Gate selected cluster' : `Gate cluster ${clusterSel}`}
                </button>
              </div>
              <p className="fs-hint">
                One gate per cluster on the {run.step.name} parameter. They appear in the Gating
                view and in tables.
              </p>
              {madeIds.length > 0 && (
                <p className="fs-an-ok" role="status">
                  {madeIds.length} gate{madeIds.length === 1 ? '' : 's'} added.{' '}
                  <button type="button" className="fs-an-link" onClick={() => gating(madeIds[0])}>
                    Show in Gating
                  </button>
                </p>
              )}
            </section>
          )}
          {summary && (
            <ClusterBars summary={summary} selected={clusterSel} onSelect={setClusterSel} />
          )}
          {run.result.flowsom && (
            <FlowSomTree som={run.result.flowsom} selected={clusterSel} onSelect={setClusterSel} />
          )}
          {run.result.explained_variance && (
            <section className="fs-an-section" aria-label="Explained variance">
              <header className="fs-an-sechead">
                <h3>Explained variance</h3>
              </header>
              <ul className="fs-an-bars">
                {run.result.explained_variance.map((v, i) => {
                  const total = run.result?.explained_variance?.reduce((a, b) => a + b, 0) || 1
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: components have a fixed order
                    <li key={i} className="fs-an-barrow-static">
                      <span className="fs-an-barlabel fs-num">PC{i + 1}</span>
                      <span className="fs-an-bartrack">
                        <span
                          className="fs-an-barfill"
                          style={{ width: `${(100 * v) / total}%` }}
                        />
                      </span>
                      <span className="fs-an-barvalue fs-num">{`${((100 * v) / total).toFixed(1)}%`}</span>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
        </div>
      </div>

      {summary && (
        <Heatmap
          markers={markers}
          summary={summary}
          selected={clusterSel}
          onSelect={setClusterSel}
        />
      )}
      {summary && clusterColumn && (
        <Compare
          column={clusterColumn}
          n={summary.n}
          sampleIds={sampleIds}
          selected={clusterSel}
          onSelect={setClusterSel}
        />
      )}
    </section>
  )
}
