import type { Dim } from '@flowstate/schemas'
import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useMemo } from 'react'
import { stepDuration } from '../../runtime/steps'
import { clusterSelectedAtom, runSelectedAtom, runTimingsAtom } from './atoms'
import { formatDuration, kindMeta, stepKind, transformLabel } from './lib'
import { paramLabelMap, runCoverage } from './results'
import { useRuns } from './useRuns'

/** Settings of the run shown in the explorer, plus the highlighted cluster. */
export function AnalysisInspector() {
  const runs = useRuns()
  const selected = useAtomValue(runSelectedAtom)
  const cluster = useAtomValue(clusterSelectedAtom)
  const timings = useAtomValue(runTimingsAtom)
  const doc = useWorkspace((s) => s.doc)
  const run = runs.find((r) => r.step.id === selected)
  const labels = useMemo(
    () => paramLabelMap((run?.step.sampleIds ?? []).flatMap((id) => doc.samples[id] ?? [])),
    [run?.step.sampleIds, doc.samples],
  )
  if (!run) {
    return <p className="fs-hint">Run or select an analysis to see its settings here.</p>
  }
  const kind = stepKind(run.step)
  const req = run.step.request as {
    params?: Dim[]
    seed?: number
    max_events_per_sample?: number | null
    options?: Record<string, unknown>
  }
  const result = run.result
  const clusters = result?.clusters
  const idx = cluster !== null ? cluster - 1 : -1
  const total = clusters?.counts.reduce((a, b) => a + b, 0) ?? 0
  const top = clusters
    ? topMarkers(
        clusters.mem,
        idx,
        clusters.d,
        (req.params ?? []).map((d) => labels[d.param] ?? d.param),
      )
    : []
  return (
    <div className="fs-an-inspect">
      <dl className="fs-props">
        <dt>Run</dt>
        <dd>{run.step.name}</dd>
        <dt>Method</dt>
        <dd>{kind ? kindMeta(kind).title : '?'}</dd>
        <dt>Status</dt>
        <dd>{run.status}</dd>
        <dt>Events used</dt>
        <dd className="fs-num">
          {result
            ? runCoverage(result).subsampled
              ? `${result.n_used.toLocaleString()} of ${runCoverage(result).total.toLocaleString()}`
              : result.n_used.toLocaleString()
            : '-'}
        </dd>
        <dt>Per sample</dt>
        <dd className="fs-num">
          {req.max_events_per_sample ? req.max_events_per_sample.toLocaleString() : 'all'}
        </dd>
        <dt>Seed</dt>
        <dd className="fs-num">{req.seed ?? '-'}</dd>
        <dt>Time</dt>
        <dd className="fs-num">{formatDuration(timings[run.step.id] ?? stepDuration(run.step))}</dd>
        {result?.modularity !== undefined && (
          <>
            <dt>Modularity</dt>
            <dd className="fs-num">{result.modularity.toFixed(3)}</dd>
          </>
        )}
      </dl>
      <h4 className="fs-an-h4">Samples</h4>
      <ul className="fs-an-plainlist">
        {run.step.sampleIds.map((id) => (
          <li key={id} title={doc.samples[id]?.name ?? id}>
            {doc.samples[id]?.name ?? id}
          </li>
        ))}
      </ul>
      <h4 className="fs-an-h4">Parameters</h4>
      <ul className="fs-an-plainlist">
        {(req.params ?? []).map((d) => (
          <li key={d.param}>
            {labels[d.param] ?? d.param}{' '}
            <span className="fs-an-muted">{transformLabel(d.transform)}</span>
          </li>
        ))}
      </ul>
      {req.options && Object.keys(req.options).length > 0 && (
        <>
          <h4 className="fs-an-h4">Options</h4>
          <dl className="fs-props">
            {Object.entries(req.options).map(([k, v]) => (
              <div key={k} className="fs-an-kv">
                <dt>{k}</dt>
                <dd className="fs-num">
                  {k === 'merge' && Array.isArray(v)
                    ? (v as unknown[])
                        .map((g) => (Array.isArray(g) ? g.join('+') : String(g)))
                        .join(', ')
                    : String(v)}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {run.columns && (
        <>
          <h4 className="fs-an-h4">New parameters</h4>
          <ul className="fs-an-plainlist">
            {[
              ...(run.columns.embedding ?? []),
              ...(run.columns.cluster ? [run.columns.cluster] : []),
              ...run.columns.others,
            ].map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      )}
      {clusters && idx >= 0 && idx < clusters.n && (
        <>
          <h4 className="fs-an-h4">Cluster {cluster}</h4>
          <dl className="fs-props">
            <dt>Events</dt>
            <dd className="fs-num">{(clusters.counts[idx] ?? 0).toLocaleString()}</dd>
            <dt>Share</dt>
            <dd className="fs-num">
              {total ? `${((100 * (clusters.counts[idx] ?? 0)) / total).toFixed(1)}%` : '-'}
            </dd>
          </dl>
          <p className="fs-hint">Top enriched markers (MEM ≥ +1)</p>
          {top.length === 0 && <p className="fs-an-muted">None</p>}
          <ul className="fs-an-plainlist">
            {top.map((t) => (
              <li key={t.name}>
                {t.name} <span className="fs-an-muted fs-num">{`+${Math.round(t.score)}`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function topMarkers(mem: number[], row: number, d: number, names: string[]) {
  const scores = Array.from({ length: Math.min(d, names.length) }, (_, j) => ({
    name: names[j] ?? `P${j + 1}`,
    score: mem[row * d + j] ?? 0,
  }))
  return scores
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .filter((s) => Math.round(s.score) >= 1)
}
