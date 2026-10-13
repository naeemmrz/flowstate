import type { BeadNormResult, DebarcodeResult } from '@flowstate/engine'
import { useWorkspace } from '@flowstate/state'
import { useAtom } from 'jotai'
import { Filter, Play, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { removeStep, runStep, useRuntime, useSteps } from '../../runtime'
import { addRangeGate } from './actions'
import { BarChart, LineChart } from './Chart'
import { fmtNum } from './qcLib'
import {
  type BeadForm,
  beadFormAtom,
  type CytofSection,
  cytofSectionAtom,
  debarcodeFormAtom,
  gaussFormAtom,
} from './state'

const SECTIONS: [CytofSection, string][] = [
  ['bead', 'Bead normalisation'],
  ['debarcode', 'Debarcoding'],
  ['gauss', 'Gaussian filter'],
]

export function beadRequest(f: BeadForm): Record<string, unknown> {
  return {
    config: {
      channels: f.channels
        .split(/[,\s]+/)
        .map((c) => c.trim())
        .filter(Boolean),
      window: Math.max(10, Math.round(f.window)),
      remove_beads: f.removeBeads,
      remove_doublets: f.removeDoublets,
    },
  }
}

/** Parse a 0/1 barcode key pasted as CSV (one barcode per line). */
export function parseKeyCsv(text: string): number[][] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(/[,;\t ]+/).map((v) => (Number(v) ? 1 : 0)))
}

export function CytofPanel({ sampleId }: { sampleId: string }) {
  const [section, setSection] = useAtom(cytofSectionAtom)
  return (
    <div className="fsq-body">
      <div className="fsx-tabs" role="tablist" aria-label="CyTOF tools">
        {SECTIONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={section === id}
            className="fsx-tab"
            onClick={() => setSection(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {section === 'bead' && <BeadSection sampleId={sampleId} />}
      {section === 'debarcode' && <DebarcodeSection sampleId={sampleId} />}
      {section === 'gauss' && <GaussSection sampleId={sampleId} />}
    </div>
  )
}

/** Latest step of one kind covering a sample. */
function useStepFor(kind: 'bead' | 'debarcode' | 'gauss', sampleId: string) {
  const doc = useWorkspace((s) => s.doc)
  const results = useSteps((s) => s.results)
  const errors = useSteps((s) => s.errors)
  const status = useSteps((s) => s.status)
  for (const id of [...doc.stepOrder].reverse()) {
    const st = doc.steps[id]
    if (st?.kind === kind && st.sampleIds.includes(sampleId)) {
      return { step: st, result: results[id], error: errors[id], status: status[id] }
    }
  }
  return null
}

function useRunner() {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const go = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }
  return { busy, msg, setMsg, go }
}

function Intro({ children }: { children: React.ReactNode }) {
  return <p className="fsx-muted fsq-intro">{children}</p>
}

function BeadSection({ sampleId }: { sampleId: string }) {
  const doc = useWorkspace((s) => s.doc)
  const [form] = useAtom(beadFormAtom)
  const { busy, msg, setMsg, go } = useRunner()
  const entry = useStepFor('bead', sampleId)
  const sample = doc.samples[sampleId]
  const all = doc.sampleOrder
  const result: BeadNormResult | undefined =
    entry?.result?.kind === 'bead'
      ? entry.result.value.find((v) => v.sampleId === sampleId)?.result
      : undefined

  return (
    <>
      <Intro>
        Normalises signal drift with EQ beads (Finck et al. 2013): bead events are found, their
        intensity is smoothed over time, and every channel is divided by the bead slope. Beads are
        flagged in a <code>Bead</code> column and in <code>BeadKeep</code>. Settings are in the
        inspector.
      </Intro>
      <div className="fsx-toolbar">
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={busy || !!entry}
          onClick={() =>
            void go(() => runStep('bead', 'Bead normalisation', [sampleId], beadRequest(form)))
          }
        >
          <Play size={13} /> Normalise {sample?.name}
        </button>
        <button
          type="button"
          className="fsx-btn"
          disabled={busy || !!entry}
          onClick={() =>
            void go(() => runStep('bead', 'Bead normalisation', all, beadRequest(form)))
          }
        >
          Normalise all {all.length}
        </button>
        {entry && (
          <>
            <button
              type="button"
              className="fsx-btn"
              onClick={() => removeStep(entry.step.id)}
              title="Restore the original channels"
            >
              <Undo2 size={13} /> Revert ({entry.step.sampleIds.length} sample
              {entry.step.sampleIds.length === 1 ? '' : 's'})
            </button>
            <button
              type="button"
              className="fsx-btn"
              onClick={() =>
                setMsg({
                  ok: true,
                  text: addRangeGate(sampleId, 'Not beads', 'BeadKeep', [0.5, null]).message,
                })
              }
            >
              <Filter size={13} /> Gate out beads
            </button>
          </>
        )}
        {busy && (
          <span className="fsx-muted" role="status">
            Running…
          </span>
        )}
      </div>
      {entry?.error && (
        <p className="fsx-error" role="alert">
          {entry.error}
        </p>
      )}
      {msg && <p className={msg.ok ? 'fsx-muted' : 'fsx-error'}>{msg.text}</p>}
      {result && <BeadResult r={result} />}
    </>
  )
}

function BeadResult({ r }: { r: BeadNormResult }) {
  const rep = r.report
  const xs = rep.slopes_over_time.map((p) => p[0])
  const ys = rep.slopes_over_time.map((p) => p[1])
  return (
    <>
      <div className="fsq-cards" data-testid="bead-report">
        <div className="fsq-card">
          <span className="fsq-card-k">Beads</span>
          <span className="fsq-card-v fs-num">{rep.n_beads.toLocaleString()}</span>
        </div>
        <div className="fsq-card">
          <span className="fsq-card-k">Bead doublets</span>
          <span className="fsq-card-v fs-num">{rep.n_bead_doublets.toLocaleString()}</span>
        </div>
        <div className="fsq-card">
          <span className="fsq-card-k">Bead cutoff</span>
          <span className="fsq-card-v fs-num">{fmtNum(rep.bead_threshold)}</span>
        </div>
        <div className="fsq-card">
          <span className="fsq-card-k">Corrected channels</span>
          <span className="fsq-card-v fs-num">{r.corrected.length}</span>
        </div>
      </div>
      {xs.length > 1 && (
        <figure className="fsq-fig">
          <figcaption>
            Bead intensity relative to baseline{' '}
            <span className="fsx-muted">before = line, after = dashed 1.0</span>
          </figcaption>
          <LineChart
            title="Bead intensity relative to baseline, before and after normalisation"
            series={[
              { label: 'Before', xs, ys },
              { label: 'After', xs: [xs[0] ?? 0, xs.at(-1) ?? 1], ys: [1, 1], reference: true },
            ]}
            xLabel="Event"
            yLabel="× baseline"
          />
          <div className="fsq-legend" aria-hidden>
            <span>
              <i className="fsq-sw fsq-sw-line" /> before
            </span>
            <span>
              <i className="fsq-sw fsq-sw-ref" /> after (flat)
            </span>
          </div>
        </figure>
      )}
      <table className="fsx-ws-table" aria-label="Bead channels">
        <thead>
          <tr>
            <th>Bead channel</th>
            <th className="fsx-r">Baseline</th>
          </tr>
        </thead>
        <tbody>
          {rep.bead_channels.map((c, i) => (
            <tr key={c}>
              <td>{c}</td>
              <td className="fsx-r fs-num">{fmtNum(rep.baseline[i] ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

function DebarcodeSection({ sampleId }: { sampleId: string }) {
  const doc = useWorkspace((s) => s.doc)
  const [form] = useAtom(debarcodeFormAtom)
  const { busy, msg, setMsg, go } = useRunner()
  const entry = useStepFor('debarcode', sampleId)
  const sample = doc.samples[sampleId]
  const result: DebarcodeResult | undefined =
    entry?.result?.kind === 'debarcode'
      ? entry.result.value.find((v) => v.sampleId === sampleId)?.result
      : undefined

  const request = (): Record<string, unknown> => {
    const rows = parseKeyCsv(form.csv)
    const key = form.mode === 'choose' ? { n: form.n, m: form.m } : { rows }
    const cols = form.mode === 'choose' ? form.n : (rows[0]?.length ?? 0)
    if (form.channels.length !== cols) {
      throw new Error(
        `The key has ${cols} columns but ${form.channels.length} barcode channels are selected.`,
      )
    }
    return {
      key,
      channels: form.channels,
      cofactor: form.cofactor,
      ...(form.autoSep ? {} : { sep_cutoff: form.sep }),
      ...(form.autoMahal ? {} : { mahal_cutoff: form.mahal }),
    }
  }

  return (
    <>
      <Intro>
        Assigns each event to a barcode with the single-cell debarcoder of Zunder et al. 2015, then
        drops ambiguous events using a separation and a Mahalanobis distance cutoff. Results go into{' '}
        <code>Barcode</code>, <code>BC_separation</code> and <code>BC_mahalanobis</code>. Choose the
        key and channels in the inspector.
      </Intro>
      <div className="fsx-toolbar">
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={busy || !!entry}
          onClick={() => void go(() => runStep('debarcode', 'Debarcode', [sampleId], request()))}
        >
          <Play size={13} /> Debarcode {sample?.name}
        </button>
        <button
          type="button"
          className="fsx-btn"
          disabled={busy || !!entry}
          onClick={() =>
            void go(() => runStep('debarcode', 'Debarcode', doc.sampleOrder, request()))
          }
        >
          Debarcode all {doc.sampleOrder.length}
        </button>
        {entry && (
          <>
            <button type="button" className="fsx-btn" onClick={() => removeStep(entry.step.id)}>
              <Undo2 size={13} /> Remove results
            </button>
            <button
              type="button"
              className="fsx-btn"
              disabled={!result}
              onClick={() => {
                if (!result) return
                const out: string[] = []
                result.counts.forEach((c, i) => {
                  if (c > 0) {
                    const r = addRangeGate(sampleId, `Barcode ${i + 1}`, 'Barcode', [
                      i + 0.5,
                      i + 1.5,
                    ])
                    if (!r.ok) out.push(r.message)
                  }
                })
                setMsg({
                  ok: out.length === 0,
                  text: out[0] ?? 'Added a gate for each barcode with events.',
                })
              }}
            >
              <Filter size={13} /> Create gates per barcode
            </button>
          </>
        )}
        {busy && (
          <span className="fsx-muted" role="status">
            Running…
          </span>
        )}
      </div>
      {entry?.error && (
        <p className="fsx-error" role="alert">
          {entry.error}
        </p>
      )}
      {msg && <p className={msg.ok ? 'fsx-muted' : 'fsx-error'}>{msg.text}</p>}
      {result && <DebarcodeResultView sampleId={sampleId} r={result} />}
    </>
  )
}

function useHist(sampleId: string, param: string, range: [number, number] | null) {
  const engine = useRuntime((s) => s.engine)
  const eid = useRuntime((s) => s.engineIds[sampleId])
  const [counts, setCounts] = useState<number[] | null>(null)
  const key = range ? `${range[0]}:${range[1]}` : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes the range
  useEffect(() => {
    if (!engine || !eid || !range) return
    let live = true
    void engine
      .hist1d({
        sample: eid,
        x: { param, transform: { type: 'linear' } },
        range,
        bins: 48,
        gates: [],
        population: null,
      })
      .then((h) => live && setCounts(Array.from(h.data)))
      .catch(() => live && setCounts(null))
    return () => {
      live = false
    }
  }, [engine, eid, param, key])
  return counts
}

function DebarcodeResultView({ sampleId, r }: { sampleId: string; r: DebarcodeResult }) {
  const doc = useWorkspace((s) => s.doc)
  const params = doc.samples[sampleId]?.params ?? []
  const sepP = params.find((p) => p.name === 'BC_separation')
  const mahP = params.find((p) => p.name === 'BC_mahalanobis')
  const sepRange: [number, number] | null = sepP
    ? [0, Math.max(sepP.max, r.sep_cutoff * 1.2, 0.01)]
    : null
  const mahRange: [number, number] | null = mahP
    ? [0, Math.max(mahP.p99, r.mahal_cutoff * 1.2, 1)]
    : null
  const sep = useHist(sampleId, 'BC_separation', sepRange)
  const mah = useHist(sampleId, 'BC_mahalanobis', mahRange)
  const total = r.yields.reduce((a, b) => a + b, 0)
  const order = r.counts.map((c, i) => ({ i, c })).sort((a, b) => b.c - a.c)
  return (
    <>
      <div className="fsq-cards" data-testid="debarcode-report">
        <div className="fsq-card">
          <span className="fsq-card-k">Overall yield</span>
          <span className="fsq-card-v fs-num">{(total * 100).toFixed(1)}%</span>
        </div>
        <div className="fsq-card">
          <span className="fsq-card-k">Barcodes in key</span>
          <span className="fsq-card-v fs-num">{r.n_barcodes}</span>
        </div>
        <div className="fsq-card">
          <span className="fsq-card-k">Separation cutoff</span>
          <span className="fsq-card-v fs-num">{r.sep_cutoff.toFixed(3)}</span>
        </div>
        <div className="fsq-card">
          <span className="fsq-card-k">Mahalanobis cutoff</span>
          <span className="fsq-card-v fs-num">{r.mahal_cutoff.toFixed(1)}</span>
        </div>
      </div>
      <div className="fsq-multiples">
        {sep && sepRange && (
          <figure className="fsq-fig">
            <figcaption>Barcode separation</figcaption>
            <BarChart
              title="Barcode separation histogram"
              counts={sep}
              lo={sepRange[0]}
              hi={sepRange[1]}
              xLabel="separation"
              cutoff={r.sep_cutoff}
            />
          </figure>
        )}
        {mah && mahRange && (
          <figure className="fsq-fig">
            <figcaption>Mahalanobis distance²</figcaption>
            <BarChart
              title="Mahalanobis distance histogram"
              counts={mah}
              lo={mahRange[0]}
              hi={mahRange[1]}
              xLabel="distance²"
              cutoff={r.mahal_cutoff}
            />
          </figure>
        )}
      </div>
      <div className="fsx-scroll fsq-table">
        <table className="fsx-ws-table" aria-label="Barcode yields">
          <thead>
            <tr>
              <th>Barcode</th>
              <th className="fsx-r">Events</th>
              <th className="fsx-r">Yield</th>
            </tr>
          </thead>
          <tbody>
            {order.slice(0, 200).map(({ i, c }) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td className="fsx-r fs-num">{c.toLocaleString()}</td>
                <td className="fsx-r fs-num">{((r.yields[i] ?? 0) * 100).toFixed(2)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

const BOUND_KEYS = ['event_length', 'center', 'offset', 'width', 'residual'] as const

function GaussSection({ sampleId }: { sampleId: string }) {
  const doc = useWorkspace((s) => s.doc)
  const [form] = useAtom(gaussFormAtom)
  const { busy, msg, setMsg, go } = useRunner()
  const entry = useStepFor('gauss', sampleId)
  const sample = doc.samples[sampleId]
  const result =
    entry?.result?.kind === 'gauss'
      ? entry.result.value.find((v) => v.sampleId === sampleId)
      : undefined

  const request = (): Record<string, unknown> => {
    if (form.auto) return { n_mad: form.nMad }
    const filter: Record<string, [number, number] | null> = {}
    for (const k of BOUND_KEYS) {
      const [lo, hi] = form.manual[k]
      filter[k] =
        lo !== '' && hi !== '' && Number.isFinite(Number(lo)) && Number.isFinite(Number(hi))
          ? [Number(lo), Number(hi)]
          : null
    }
    return { filter }
  }

  return (
    <>
      <Intro>
        Removes debris and doublets with the Gaussian pulse parameters (Event_length, Center,
        Offset, Width, Residual). The result is a <code>GaussOK</code> column (1 keep). Automatic
        bounds use the median ± n×MAD of each parameter.
      </Intro>
      <div className="fsx-toolbar">
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={busy || !!entry}
          onClick={() => void go(() => runStep('gauss', 'GaussOK', [sampleId], request()))}
        >
          <Play size={13} /> Filter {sample?.name}
        </button>
        <button
          type="button"
          className="fsx-btn"
          disabled={busy || !!entry}
          onClick={() => void go(() => runStep('gauss', 'GaussOK', doc.sampleOrder, request()))}
        >
          Filter all {doc.sampleOrder.length}
        </button>
        {entry && (
          <>
            <button type="button" className="fsx-btn" onClick={() => removeStep(entry.step.id)}>
              <Undo2 size={13} /> Remove results
            </button>
            <button
              type="button"
              className="fsx-btn"
              onClick={() =>
                setMsg({
                  ok: true,
                  text: addRangeGate(sampleId, 'Gaussian OK', 'GaussOK', [0.5, null]).message,
                })
              }
            >
              <Filter size={13} /> Gate GaussOK
            </button>
          </>
        )}
        {busy && (
          <span className="fsx-muted" role="status">
            Running…
          </span>
        )}
      </div>
      {entry?.error && (
        <p className="fsx-error" role="alert">
          {entry.error}
        </p>
      )}
      {msg && <p className={msg.ok ? 'fsx-muted' : 'fsx-error'}>{msg.text}</p>}
      {result && sample && (
        <div className="fsq-cards" data-testid="gauss-report">
          <div className="fsq-card">
            <span className="fsq-card-k">Kept</span>
            <span className="fsq-card-v fs-num">{result.n_keep.toLocaleString()}</span>
            <span className="fsx-muted fs-num">
              {sample.nEvents ? ((100 * result.n_keep) / sample.nEvents).toFixed(1) : '0'}% of
              events
            </span>
          </div>
        </div>
      )}
    </>
  )
}
