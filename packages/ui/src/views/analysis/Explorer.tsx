import type { Dim } from '@flowstate/schemas'
import { newId, useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { AlertTriangle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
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
import {
  clusterGates,
  clusterSummary,
  engineMessage,
  kindMeta,
  populationOptions,
  stepKind,
  tinyClusters,
} from './lib'
import { paramLabelMap, runCoverage } from './results'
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
  const [made, setMade] = useState<{ added: number; kept: number; skipped: number } | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the run changes
  useEffect(() => {
    setMadeIds([])
    setMade(null)
  }, [run.step.id])

  const kind = stepKind(run.step)
  const summary = clusterSummary(run.result ?? undefined)
  const tiny = summary ? tinyClusters(summary.counts) : []
  const unitWord = kind === 'flowsom' ? 'metacluster' : 'cluster'
  const clusterColumn = run.columns?.cluster ?? null
  const markers = (run.step.request as { params?: Dim[] }).params?.map((d) => d.param) ?? []
  const labels = useMemo(
    () => paramLabelMap(run.step.sampleIds.flatMap((id) => doc.samples[id] ?? [])),
    [run.step.sampleIds, doc.samples],
  )
  const markerLabels = markers.map((m) => labels[m] ?? m)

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
    const plan = clusterGates({
      column: clusterColumn,
      runName: run.step.name,
      n: summary.n,
      parent,
      existing: Object.values(group.gates),
      makeId: newId,
      unit: kind === 'flowsom' ? 'Metacluster' : 'Cluster',
      stepId: run.step.id,
      ...(only ? { only } : { skip: tiny }),
    })
    // one undo step for the whole batch
    const key = `cluster-gates-${newId()}`
    if (plan.add.length) dispatch({ type: 'addGates', groupId: group.id, gates: plan.add }, key)
    for (const g of plan.update) {
      dispatch(
        {
          type: 'updateGate',
          groupId: group.id,
          gateId: g.id,
          patch: { name: g.name, shape: g.shape, ...(g.color ? { color: g.color } : {}) },
        },
        key,
      )
    }
    setMadeIds(plan.ids)
    const nAdd = plan.add.length
    const nOld = plan.ids.length - nAdd
    const plural = (k: number) => (k === 1 ? '' : 's')
    const skipped = only ? 0 : tiny.length
    setMade({ added: nAdd, kept: nOld, skipped })
    setToast({
      id: Date.now(),
      text:
        nAdd > 0
          ? `${nAdd} cluster gate${plural(nAdd)} created${nOld ? `, ${nOld} already existed` : ''}. Find them in the Gating view.`
          : `The ${nOld} cluster gate${plural(nOld)} already exist${nOld === 1 ? 's' : ''}; ${plan.update.length ? 'names updated' : 'nothing to change'}.`,
    })
  }

  if (run.status !== 'ready' || !run.result || !kind) {
    return (
      <section className="fs-an-section" aria-label="Results">
        <p className="fs-hint">
          {run.status === 'error'
            ? `This run failed: ${engineMessage(run.error ?? 'unknown error')}`
            : 'Waiting for the run to finish…'}
        </p>
      </section>
    )
  }

  const meta = kindMeta(kind)
  const cov = runCoverage(run.result)
  const ev = run.result.explained_variance
  const evTotal = ev?.reduce((a, b) => a + b, 0) ?? 0
  return (
    <section className="fs-an-explorer" aria-label={`Results of ${run.step.name}`}>
      <header className="fs-an-sechead">
        <h2>{run.step.name}</h2>
        <span className="fs-an-muted" data-testid="run-coverage">
          {meta.title} ·{' '}
          {cov.subsampled
            ? `computed on ${cov.used.toLocaleString()} of ${cov.total.toLocaleString()} events`
            : `${cov.used.toLocaleString()} events`}
          {cov.subsampled &&
            cov.propagated &&
            (kind === 'pca' ? ' (projected onto all events)' : ' (labels assigned to all events)')}
          {cov.subsampled &&
            !cov.propagated &&
            meta.embedding &&
            ' (other events have no embedding values)'}{' '}
          · {sampleIds.length} sample{sampleIds.length === 1 ? '' : 's'}
        </span>
      </header>

      <div className="fs-an-grid">
        <EmbeddingPlot
          run={run}
          derived={derived}
          clusterColumns={clusterColumns}
          labels={labels}
        />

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
              {tiny.length > 0 && (
                <p className="fs-an-warn" role="note" data-testid="tiny-clusters">
                  <AlertTriangle size={14} aria-hidden /> {tiny.length} {unitWord}
                  {tiny.length === 1 ? ' holds' : 's hold'} &lt; 0.1% of events (
                  {tiny
                    .map((i) => `${kind === 'flowsom' ? 'Metacluster' : 'Cluster'} ${i}`)
                    .join(', ')}
                  ). {tiny.length === 1 ? 'It is' : 'They are'} skipped when making gates from
                  clusters; consider fewer {unitWord}s.
                </p>
              )}
              <p className="fs-hint">
                One gate per cluster on the {run.step.name} parameter. They appear in the Gating
                view and in tables. Clicking again updates the same gates instead of adding copies.
              </p>
              {madeIds.length > 0 && made && (
                <p className="fs-an-ok" role="status">
                  {made.added > 0
                    ? `${made.added} gate${made.added === 1 ? '' : 's'} added${made.kept ? `, ${made.kept} already present` : ''}.`
                    : `${made.kept} gate${made.kept === 1 ? '' : 's'} already present; updated.`}{' '}
                  {made.skipped > 0 &&
                    `${made.skipped} near-empty ${unitWord}${made.skipped === 1 ? '' : 's'} (< 0.1% of events) skipped. `}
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
          {ev && (
            <section className="fs-an-section" aria-label="Explained variance">
              <header className="fs-an-sechead">
                <h3>Explained variance</h3>
                <span className="fs-an-muted fs-num" data-testid="pca-total">
                  {`PC1–${ev.length} explain ${(100 * evTotal).toFixed(1)}% of variance`}
                </span>
              </header>
              <ul className="fs-an-bars">
                {ev.map((v, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: components have a fixed order
                  <li key={i} className="fs-an-barrow-static">
                    <span className="fs-an-barlabel fs-num">PC{i + 1}</span>
                    <span className="fs-an-bartrack">
                      <span
                        className="fs-an-barfill"
                        style={{ width: `${Math.min(100, 100 * v)}%` }}
                      />
                    </span>
                    <span className="fs-an-barvalue fs-num">{`${(100 * v).toFixed(1)}%`}</span>
                  </li>
                ))}
              </ul>
              <p className="fs-hint">Share of the total variance of all input parameters.</p>
            </section>
          )}
        </div>
      </div>

      {summary && (
        <Heatmap
          markers={markerLabels}
          summary={summary}
          selected={clusterSel}
          onSelect={setClusterSel}
        />
      )}
      {summary && clusterColumn && (
        <Compare
          column={clusterColumn}
          runName={run.step.name}
          unit={kind === 'flowsom' ? 'Metacluster' : 'Cluster'}
          n={summary.n}
          sampleIds={sampleIds}
          selected={clusterSel}
          onSelect={setClusterSel}
        />
      )}
    </section>
  )
}
