import { useWorkspace } from '@flowstate/state'
import { Download } from 'lucide-react'
import { useEffect, useState } from 'react'
import { downloadBlob } from '../../export/download'
import { sharedNamePrefix, trimSampleName } from '../../export/sampleName'
import { useRuntime } from '../../runtime'
import { useEngine } from '../../shell/EngineProvider'
import { categoricalColor, frequencies, startEllipsis } from './lib'
import { abundanceCsv } from './results'

const NAME_CHARS = 22

/** Stacked bars and a table of cluster counts and frequency per sample, from a histogram of the cluster column. */
export function Compare({
  column,
  runName,
  unit = 'Cluster',
  n,
  sampleIds,
  selected,
  onSelect,
  hidden = [],
  clusterNames,
}: {
  column: string
  runName: string
  /** `Cluster` or `Metacluster`. */
  unit?: string
  n: number
  sampleIds: string[]
  selected: number | null
  onSelect: (c: number | null) => void
  /** Cluster ids (1-based) left out of the table (near-empty clusters; the CSV keeps them). */
  hidden?: number[]
  /** Names of the cluster gates, by cluster id. */
  clusterNames?: ReadonlyMap<number, string> | undefined
}) {
  const nm = (id: number) => clusterNames?.get(id)
  const full = (id: number) => `${unit} ${id}${nm(id) ? ` ${nm(id)}` : ''}`
  const hide = new Set(hidden)
  const engine = useEngine()
  const doc = useWorkspace((s) => s.doc)
  const engineIds = useRuntime((s) => s.engineIds)
  const [counts, setCounts] = useState<number[][] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showTable, setShowTable] = useState(false)
  const key = JSON.stringify([column, n, sampleIds.map((s) => engineIds[s])])

  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes the inputs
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
          out.push(Array.from(h.data))
        }
        if (live) setCounts(out)
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      live = false
    }
  }, [engine, key])

  const freq = counts ? frequencies(counts) : null
  const names = sampleIds.map((id) => doc.samples[id]?.name ?? id)
  // the part every name shares goes (as in Layout), what is left is cut at the start if need be
  const trim = { remove: '', prefix: sharedNamePrefix(names) }
  const exportCsv = () => {
    if (!counts) return
    const csv = abundanceCsv(names, counts, full)
    const file = `${runName.replace(/[^\w.-]+/g, '_')}_abundance.csv`
    downloadBlob(file, new Blob([csv], { type: 'text/csv' }))
  }
  return (
    <section className="fs-an-section" aria-label="Compare samples">
      <header className="fs-an-sechead">
        <h3>{unit} frequency by sample</h3>
        <div className="fs-an-inline">
          <label className="fs-an-check">
            <input
              type="checkbox"
              checked={showTable}
              onChange={(e) => setShowTable(e.target.checked)}
            />
            <span>Table</span>
          </label>
          <button
            type="button"
            className="fs-an-btn"
            disabled={!counts}
            onClick={exportCsv}
            title="Counts and % of each sample, one row per sample and cluster"
          >
            <Download size={14} /> Export CSV
          </button>
        </div>
      </header>
      {error && (
        <p className="fs-an-error" role="alert">
          {error}
        </p>
      )}
      {freq && (
        <ul className="fs-an-stacks" data-testid="compare-samples">
          {sampleIds.map((id, si) => (
            <li key={id} className="fs-an-stackrow">
              <span className="fs-an-stacklabel" title={names[si]}>
                {startEllipsis(trimSampleName(names[si] ?? '', trim), NAME_CHARS)}
              </span>
              <span
                className="fs-an-stack"
                role="img"
                aria-label={`Cluster frequencies for ${doc.samples[id]?.name}`}
              >
                {(freq[si] ?? []).map((f, ci) => {
                  const cid = ci + 1
                  if (f <= 0) return null
                  return (
                    <button
                      key={cid}
                      type="button"
                      className="fs-an-seg-cell"
                      style={{
                        width: `${f * 100}%`,
                        background: categoricalColor(ci),
                        opacity: selected === null || selected === cid ? 1 : 0.25,
                      }}
                      title={`${names[si]}, ${full(cid)}: ${(f * 100).toFixed(1)}% (${(counts?.[si]?.[ci] ?? 0).toLocaleString()} events)`}
                      aria-label={`${full(cid)}: ${(f * 100).toFixed(1)} percent`}
                      onClick={() => onSelect(selected === cid ? null : cid)}
                    />
                  )
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {freq && counts && showTable && (
        <div className="fs-an-scroll fs-an-abund-wrap">
          <table className="fs-an-table fs-an-abund" data-testid="abundance-table">
            <caption className="fs-sr">{`${unit} counts and percentages per sample`}</caption>
            <thead>
              <tr>
                <th scope="col">Sample</th>
                {Array.from({ length: n }, (_, ci) =>
                  hide.has(ci + 1) ? null : (
                    // biome-ignore lint/suspicious/noArrayIndexKey: clusters have a fixed order
                    <th key={ci} scope="col" className="fs-num" title={nm(ci + 1)}>
                      <span className="fs-an-dot" style={{ background: categoricalColor(ci) }} />
                      {ci + 1}
                    </th>
                  ),
                )}
                <th scope="col" className="fs-num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {sampleIds.map((id, si) => {
                const row = counts[si] ?? []
                const total = row.reduce((a, b) => a + b, 0)
                return (
                  <tr key={id}>
                    <th scope="row" className="fs-an-abund-name" title={names[si]}>
                      {names[si]}
                    </th>
                    {row.map((c, ci) =>
                      hide.has(ci + 1) ? null : (
                        // biome-ignore lint/suspicious/noArrayIndexKey: clusters have a fixed order
                        <td key={ci} className="fs-num">
                          {c.toLocaleString()}
                          <span className="fs-an-muted">{` ${((freq[si]?.[ci] ?? 0) * 100).toFixed(1)}%`}</span>
                        </td>
                      ),
                    )}
                    <td className="fs-num">{total.toLocaleString()}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {!freq && !error && <p className="fs-hint">Counting events…</p>}
    </section>
  )
}
