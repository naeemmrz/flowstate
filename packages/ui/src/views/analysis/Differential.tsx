import { transformFor, useWorkspace } from '@flowstate/state'
import { Download } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { downloadBlob } from '../../export/download'
import { useRuntime } from '../../runtime'
import { useEngine } from '../../shell/EngineProvider'
import { pairingPick } from '../charts/ChartSettings'
import { keyTitle, keyValue } from '../charts/data'
import { formatP } from '../charts/stats'
import { adjustRows, compareLevels, type DiffTest, diffCsv, log2Ratio } from './differential'

type Measure = 'abundance' | 'state'

interface Row {
  cluster: number
  marker?: string
  meanA: number
  meanB: number
  diff: number
  fold?: number
  nA: number
  nB: number
  p: number
  adj: number
  test: string
}

const MIN_EVENTS = 10
type SortKey = 'cluster' | 'marker' | 'meanA' | 'meanB' | 'diff' | 'n' | 'p' | 'adj'
/** Barcode, DNA, bead and acquisition channels of mass cytometry files: not markers to compare. */
const NOT_A_MARKER =
  /^(BC\d+|DNA-?\d*|Bead|Time|Cell_length|Event_length|Center|Offset|Width|Residual|Pt19\d|Ir19\d)/i

const median = (v: number[]) => {
  if (v.length === 0) return Number.NaN
  const s = Float64Array.from(v).sort()
  const m = s.length >> 1
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2
}

/**
 * Differential abundance and differential state between two levels of a sample key (a tag, a
 * keyword or the group), optionally paired by another key: per cluster, the frequency of the
 * cluster in each sample (abundance), or the median of a marker in the cluster (state), tested
 * with a paired or unpaired test and adjusted for the number of rows (Benjamini-Hochberg).
 */
export function Differential({
  column,
  runName,
  stepId,
  unit,
  n,
  sampleIds,
  hidden,
  exclude,
  inputs,
  selected,
  onSelect,
}: {
  column: string
  runName: string
  /** The run, to find the gates made from its clusters. */
  stepId: string
  unit: string
  n: number
  sampleIds: string[]
  hidden: number[]
  /** Parameters that are not measurements (clustering inputs, embeddings, cluster columns). */
  exclude: Set<string>
  /** Markers the clustering used: left out of the state markers by default. */
  inputs: string[]
  selected: number | null
  onSelect: (c: number | null) => void
}) {
  const engine = useEngine()
  const doc = useWorkspace((s) => s.doc)
  const engineIds = useRuntime((s) => s.engineIds)
  const samples = useMemo(
    () => sampleIds.flatMap((id) => doc.samples[id] ?? []),
    [sampleIds, doc.samples],
  )
  const groupName = useCallback((id: string) => doc.groups[id]?.name ?? id, [doc.groups])

  const keys = useMemo(() => {
    const out: string[] = []
    if (new Set(samples.map((s) => s.groupId)).size > 1) out.push('group')
    for (const t of new Set(samples.flatMap((s) => Object.keys(s.tags)))) out.push(`tag:${t}`)
    const kw = new Set(samples.flatMap((s) => Object.keys(s.keywords)))
    for (const k of [...kw].sort()) {
      const vals = new Set(samples.map((s) => s.keywords[k]))
      if (!k.startsWith('$') && vals.size >= 2 && vals.size <= 12) out.push(`kw:${k}`)
    }
    return out
  }, [samples])
  const [by, setBy] = useState<string>('')
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [pairBy, setPairBy] = useState<string>('')
  const [test, setTest] = useState<DiffTest>('parametric')
  const [measure, setMeasure] = useState<Measure>('abundance')
  const [markers, setMarkers] = useState<string[] | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'adj', dir: 1 })

  const effectiveBy =
    by && keys.includes(by) ? by : (keys.find((k) => k === 'tag:Condition') ?? keys[0] ?? '')
  const levels = useMemo(
    () => [...new Set(samples.flatMap((s) => keyValue(effectiveBy, s, groupName) ?? []))].sort(),
    [samples, effectiveBy, groupName],
  )
  const levelA = levels.includes(a)
    ? a
    : (levels.find((l) => /ref|ctrl|control|unstim|untreated|wt/i.test(l)) ?? levels[0] ?? '')
  const levelB = levels.includes(b) && b !== levelA ? b : (levels.find((l) => l !== levelA) ?? '')
  const pairKeys = keys.filter((k) => k !== effectiveBy)
  const pairDefault =
    pairingPick(
      pairKeys.map((k) => [k] as const),
      true,
    )?.[0] ?? ''
  const pairing =
    pairBy === 'none' ? '' : pairBy && pairKeys.includes(pairBy) ? pairBy : pairDefault

  const allMarkers = useMemo(() => {
    const first = samples[0]
    return (first?.params ?? [])
      .filter(
        (p) =>
          (p.kind === 'mass' || p.kind === 'fluor') &&
          !exclude.has(p.name) &&
          !NOT_A_MARKER.test(p.name),
      )
      .map((p) => p.name)
  }, [samples, exclude])
  const labels = useMemo(() => {
    const out: Record<string, string> = {}
    for (const sm of samples) for (const p of sm.params) out[p.name] ??= p.stain?.trim() || p.name
    return out
  }, [samples])
  const stateDefault = useMemo(() => {
    const rest = allMarkers.filter((m) => !inputs.includes(m))
    return rest.length > 0 ? rest : allMarkers
  }, [allMarkers, inputs])
  const shown = markers ?? stateDefault

  // ---- data
  const [freq, setFreq] = useState<number[][] | null>(null) // [sample][cluster] percent
  const [med, setMed] = useState<Record<string, (number | undefined)[][]> | null>(null) // marker -> [sample][cluster]
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const idKey = JSON.stringify([column, n, sampleIds.map((s) => engineIds[s])])

  // biome-ignore lint/correctness/useExhaustiveDependencies: idKey encodes the inputs
  useEffect(() => {
    if (!engine) return
    let live = true
    setError(null)
    void (async () => {
      try {
        const out: number[][] = []
        for (const id of sampleIds) {
          const eid = engineIds[id]
          if (!eid) {
            out.push(new Array<number>(n).fill(0))
            continue
          }
          const h = await engine.hist1d({
            sample: eid,
            x: { param: column, transform: { type: 'linear' } },
            range: [0.5, n + 0.5],
            bins: n,
            gates: [],
            population: null,
          })
          const c = Array.from(h.data)
          const tot = c.reduce((s, v) => s + v, 0)
          out.push(c.map((v) => (tot > 0 ? (100 * v) / tot : 0)))
        }
        if (live) setFreq(out)
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      live = false
    }
  }, [engine, idKey])

  const stateKey = JSON.stringify([idKey, measure === 'state' ? shown : null])
  // biome-ignore lint/correctness/useExhaustiveDependencies: stateKey encodes the inputs
  useEffect(() => {
    if (!engine || measure !== 'state' || shown.length === 0) return
    let live = true
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        const out: Record<string, (number | undefined)[][]> = {}
        for (const m of shown) out[m] = []
        for (const id of sampleIds) {
          const eid = engineIds[id]
          const blank = () => new Array<number | undefined>(n).fill(undefined)
          if (!eid) {
            for (const m of shown) out[m]?.push(blank())
            continue
          }
          const cols = await engine.getColumns(eid, [column, ...shown])
          const cl = cols[0] as Float32Array
          for (let j = 0; j < shown.length; j++) {
            const name = shown[j] as string
            const raw = cols[j + 1] as Float32Array
            const spec = transformFor(doc, id, name)
            let vals: ArrayLike<number> = raw
            if (spec.type === 'asinh') vals = raw.map((x) => Math.asinh(x / spec.cofactor))
            else if (spec.type !== 'linear')
              vals = await engine.convert(spec, Array.from(raw), false)
            const per: number[][] = Array.from({ length: n }, () => [])
            for (let i = 0; i < cl.length; i++) {
              const c = Math.round(cl[i] as number)
              const v = vals[i] as number
              if (c >= 1 && c <= n && Number.isFinite(v)) (per[c - 1] as number[]).push(v)
            }
            out[name]?.push(per.map((v) => (v.length >= MIN_EVENTS ? median(v) : undefined)))
          }
          if (!live) return
        }
        if (live) setMed(out)
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (live) setBusy(false)
      }
    })()
    return () => {
      live = false
    }
  }, [engine, stateKey])

  // ---- statistics
  const rows = useMemo<Row[] | null>(() => {
    if (!levelA || !levelB) return null
    const lv = samples.map((s) => keyValue(effectiveBy, s, groupName))
    const pr = pairing ? samples.map((s) => keyValue(pairing, s, groupName)) : null
    const hide = new Set(hidden)
    const out: Row[] = []
    const clusters = Array.from({ length: n }, (_, i) => i + 1).filter((c) => !hide.has(c))
    if (measure === 'abundance') {
      if (!freq) return null
      for (const c of clusters) {
        const r = compareLevels({
          values: freq.map((f) => f[c - 1]),
          levels: lv,
          a: levelA,
          b: levelB,
          pairs: pr,
          test,
        })
        out.push({ cluster: c, ...r, fold: log2Ratio(r.meanB, r.meanA), adj: Number.NaN })
      }
    } else {
      if (!med) return null
      for (const m of shown) {
        const per = med[m]
        if (!per || per.length !== samples.length) return null
        for (const c of clusters) {
          const r = compareLevels({
            values: per.map((v) => v[c - 1]),
            levels: lv,
            a: levelA,
            b: levelB,
            pairs: pr,
            test,
          })
          out.push({ cluster: c, marker: m, ...r, adj: Number.NaN })
        }
      }
    }
    const adj = adjustRows(out.map((r) => r.p))
    out.forEach((r, i) => {
      r.adj = adj[i] as number
    })
    return out.sort(
      (x, y) =>
        (Number.isFinite(x.adj) ? x.adj : 2) - (Number.isFinite(y.adj) ? y.adj : 2) || x.p - y.p,
    )
  }, [
    freq,
    med,
    samples,
    effectiveBy,
    levelA,
    levelB,
    pairing,
    test,
    measure,
    hidden,
    n,
    shown,
    groupName,
  ])

  // the names given to the run's cluster gates (the most common one across groups), else "Cluster n"
  const gateNames = useMemo(() => {
    const votes = new Map<number, Map<string, number>>()
    for (const g of Object.values(doc.groups))
      for (const x of Object.values(g.gates)) {
        if (x.stepId !== stepId || x.dims[0]?.param !== column || x.shape.kind !== 'range') continue
        const [lo, hi] = x.shape.x
        if (lo === null || hi === null) continue
        const c = Math.round((lo + hi) / 2)
        const m = votes.get(c) ?? new Map<string, number>()
        m.set(x.name, (m.get(x.name) ?? 0) + 1)
        votes.set(c, m)
      }
    const out = new Map<number, string>()
    for (const [c, m] of votes) out.set(c, [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '')
    return out
  }, [doc.groups, stepId, column])
  const cname = useCallback((c: number) => gateNames.get(c) || `${unit} ${c}`, [gateNames, unit])
  const shownRows = useMemo(() => {
    if (!rows) return null
    const val = (r: Row): number | string => {
      switch (sort.key) {
        case 'cluster':
          return cname(r.cluster).toLowerCase()
        case 'marker':
          return (labels[r.marker ?? ''] ?? r.marker ?? '').toLowerCase()
        case 'n':
          return Math.min(r.nA, r.nB)
        case 'meanA':
        case 'meanB':
        case 'diff':
        case 'p':
        case 'adj':
          return r[sort.key]
      }
    }
    const cmp = (a: number | string, b: number | string) =>
      typeof a === 'string' || typeof b === 'string'
        ? String(a).localeCompare(String(b), undefined, { numeric: true })
        : (Number.isFinite(a) ? a : Number.POSITIVE_INFINITY) -
          (Number.isFinite(b) ? b : Number.POSITIVE_INFINITY)
    return [...rows].sort((x, y) => sort.dir * cmp(val(x), val(y)) || x.p - y.p)
  }, [rows, sort, labels, cname])
  const exportCsv = () => {
    if (!rows) return
    const csv = diffCsv(
      rows.map((r) => ({
        ...r,
        cluster: cname(r.cluster),
        marker: r.marker ? (labels[r.marker] ?? r.marker) : '',
      })),
      levelA,
      levelB,
      measure === 'state',
    )
    const part = (t: string) => t.replace(/[^\w.-]+/g, '_')
    const file = `${part(runName)}_${measure === 'state' ? 'DS' : 'DA'}_${part(levelB)}_vs_${part(levelA)}${pairing ? `_paired_by_${part(keyTitle(pairing))}` : ''}_${test === 'rank' ? 'rank' : 'ttest'}.csv`
    downloadBlob(file, new Blob([csv], { type: 'text/csv' }))
  }

  if (keys.length === 0)
    return (
      <section className="fs-an-section" aria-label="Differential analysis">
        <header className="fs-an-sechead">
          <h3>Differential analysis</h3>
        </header>
        <p className="fs-hint">
          Tag the samples (Workspace: Sample table… or a Tag column) with a condition, then compare
          the conditions here.
        </p>
      </section>
    )

  const state = measure === 'state'
  const head = (key: SortKey, text: string, num = true) => (
    <th
      className={num ? 'fs-num' : undefined}
      aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        className="fs-an-sorthead"
        onClick={() => setSort((s0) => ({ key, dir: s0.key === key && s0.dir === 1 ? -1 : 1 }))}
      >
        {text}
        {sort.key === key && (sort.dir === 1 ? ' ▲' : ' ▼')}
      </button>
    </th>
  )
  return (
    <section
      className="fs-an-section"
      aria-label="Differential analysis"
      data-testid="differential"
    >
      <header className="fs-an-sechead">
        <h3>Differential analysis</h3>
        <button
          type="button"
          className="fs-an-btn"
          disabled={!rows}
          onClick={exportCsv}
          title="One row per cluster (and marker) with the means, difference, p value and adjusted p value"
        >
          <Download size={14} /> Export CSV
        </button>
      </header>
      <div className="fs-an-diffform">
        <label className="fs-an-field-inline">
          <span>Measure</span>
          <select
            className="fs-an-select"
            aria-label="Measure"
            value={measure}
            onChange={(e) => setMeasure(e.target.value as Measure)}
          >
            <option value="abundance">Abundance: % of cells in the cluster</option>
            <option value="state">State: median of a marker in the cluster</option>
          </select>
        </label>
        <label className="fs-an-field-inline">
          <span>Compare by</span>
          <select
            className="fs-an-select"
            aria-label="Compare by"
            value={effectiveBy}
            onChange={(e) => {
              setBy(e.target.value)
              setA('')
              setB('')
            }}
          >
            {keys.map((k) => (
              <option key={k} value={k}>
                {keyTitle(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="fs-an-field-inline">
          <span>Baseline</span>
          <select
            className="fs-an-select"
            aria-label="Baseline level"
            value={levelA}
            onChange={(e) => setA(e.target.value)}
          >
            {levels
              .filter((l) => l !== levelB)
              .map((l) => (
                <option key={l}>{l}</option>
              ))}
          </select>
        </label>
        <label className="fs-an-field-inline">
          <span>against</span>
          <select
            className="fs-an-select"
            aria-label="Compared level"
            value={levelB}
            onChange={(e) => setB(e.target.value)}
          >
            {levels
              .filter((l) => l !== levelA)
              .map((l) => (
                <option key={l}>{l}</option>
              ))}
          </select>
        </label>
        <label className="fs-an-field-inline">
          <span>Paired by</span>
          <select
            className="fs-an-select"
            aria-label="Paired by"
            value={pairing || 'none'}
            onChange={(e) => setPairBy(e.target.value)}
          >
            <option value="none">Not paired</option>
            {pairKeys.map((k) => (
              <option key={k} value={k}>
                {keyTitle(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="fs-an-field-inline">
          <span>Test</span>
          <select
            className="fs-an-select"
            aria-label="Test"
            value={test}
            onChange={(e) => setTest(e.target.value as DiffTest)}
          >
            <option value="parametric">{pairing ? 'Paired t-test' : 'Welch t-test'}</option>
            <option value="rank">{pairing ? 'Wilcoxon signed-rank' : 'Mann-Whitney U'}</option>
          </select>
        </label>
      </div>
      {state && (
        <details className="fs-an-diffmarkers">
          <summary>
            Markers ({shown.length} of {allMarkers.length})
          </summary>
          <div className="fs-an-diffmarkerlist">
            {allMarkers.map((m) => (
              <label key={m} className="fs-an-check">
                <input
                  type="checkbox"
                  checked={shown.includes(m)}
                  onChange={(e) =>
                    setMarkers(e.target.checked ? [...shown, m] : shown.filter((x) => x !== m))
                  }
                />
                <span>{labels[m] ?? m}</span>
              </label>
            ))}
          </div>
        </details>
      )}
      {error && (
        <p className="fs-an-error" role="alert">
          {error}
        </p>
      )}
      {!rows && !error && (
        <p className="fs-hint">{busy ? 'Computing cluster medians…' : 'Counting events…'}</p>
      )}
      {rows && (
        <>
          <p className="fs-hint">
            {levelB} against {levelA}
            {pairing ? `, paired by ${keyTitle(pairing).toLowerCase()}` : ''}.{' '}
            {state
              ? 'Medians on the displayed scale (arcsinh for mass cytometry); a sample needs at least 10 events in the cluster. Columns show the mean of the samples; Difference is compared level minus baseline.'
              : "Percent of each sample's events that were given a cluster; log2 FC is the log2 ratio of the two means, with 0.01 percentage points added to both so an empty cluster stays finite."}{' '}
            p values are adjusted over all {rows.length} rows (Benjamini-Hochberg). Rank tests are
            exact when there are no ties and use a normal approximation with tie correction
            otherwise, so they can differ slightly from other software.
          </p>
          {rows.some((r) => Math.min(r.nA, r.nB) > 0 && Math.min(r.nA, r.nB) < 3) && (
            <p className="fs-hint fs-an-warn" role="note" data-testid="differential-lown">
              Some rows rest on fewer than 3 {pairing ? 'complete pairs' : 'samples per level'};
              their p values are not reliable. Check what the samples are paired by.
            </p>
          )}
          <div className="fs-an-tablewrap" data-testid="differential-table">
            <table className="fs-an-table">
              <thead>
                <tr>
                  {head('cluster', unit, false)}
                  {state && head('marker', 'Marker', false)}
                  {head('meanA', `${levelA}${state ? ' (median)' : ' (%)'}`)}
                  {head('meanB', `${levelB}${state ? ' (median)' : ' (%)'}`)}
                  {head('diff', state ? 'Difference' : 'log2 FC')}
                  {head('n', 'n')}
                  {head('p', 'p')}
                  {head('adj', 'Adj. p')}
                </tr>
              </thead>
              <tbody>
                {(shownRows ?? rows).slice(0, 200).map((r) => (
                  <tr
                    key={`${r.cluster}-${r.marker ?? ''}`}
                    aria-selected={selected === r.cluster}
                    onClick={() => onSelect(selected === r.cluster ? null : r.cluster)}
                    data-sig={r.adj < 0.05 || undefined}
                  >
                    <td>{cname(r.cluster)}</td>
                    {state && <td>{labels[r.marker ?? ''] ?? r.marker}</td>}
                    <td className="fs-num">{r.meanA.toFixed(state ? 2 : 1)}</td>
                    <td className="fs-num">{r.meanB.toFixed(state ? 2 : 1)}</td>
                    <td className="fs-num">{(state ? r.diff : (r.fold ?? 0)).toFixed(2)}</td>
                    <td className="fs-num">{Math.min(r.nA, r.nB)}</td>
                    <td className="fs-num">{Number.isFinite(r.p) ? formatP(r.p) : '–'}</td>
                    <td className="fs-num">{Number.isFinite(r.adj) ? formatP(r.adj) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 200 && (
            <p className="fs-hint">The first 200 of {rows.length} rows; the CSV has all of them.</p>
          )}
        </>
      )}
    </section>
  )
}
