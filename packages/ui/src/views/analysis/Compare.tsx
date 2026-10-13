import { useWorkspace } from '@flowstate/state'
import { useEffect, useState } from 'react'
import { useRuntime } from '../../runtime'
import { useEngine } from '../../shell/EngineProvider'
import { categoricalColor, frequencies } from './lib'

/** Stacked bars of cluster frequency per sample, from a histogram of the cluster column. */
export function Compare({
  column,
  n,
  sampleIds,
  selected,
  onSelect,
}: {
  column: string
  n: number
  sampleIds: string[]
  selected: number | null
  onSelect: (c: number | null) => void
}) {
  const engine = useEngine()
  const doc = useWorkspace((s) => s.doc)
  const engineIds = useRuntime((s) => s.engineIds)
  const [counts, setCounts] = useState<number[][] | null>(null)
  const [error, setError] = useState<string | null>(null)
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
  return (
    <section className="fs-an-section" aria-label="Compare samples">
      <header className="fs-an-sechead">
        <h3>Cluster frequency by sample</h3>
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
              <span className="fs-an-ellipsis fs-an-stacklabel" title={doc.samples[id]?.name}>
                {doc.samples[id]?.name}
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
                      title={`Cluster ${cid}: ${(f * 100).toFixed(1)}% (${(counts?.[si]?.[ci] ?? 0).toLocaleString()} events)`}
                      aria-label={`Cluster ${cid}: ${(f * 100).toFixed(1)} percent`}
                      onClick={() => onSelect(selected === cid ? null : cid)}
                    />
                  )
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!freq && !error && <p className="fs-hint">Counting events…</p>}
    </section>
  )
}
