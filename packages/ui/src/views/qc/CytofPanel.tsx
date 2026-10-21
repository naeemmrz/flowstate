import type { BeadNormResult, DebarcodeResult } from '@flowstate/engine'
import { type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtom } from 'jotai'
import { AlertTriangle, Filter, Play, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { TabStrip } from '../../design-system/components'
import { removeStep, useRuntime, useSteps } from '../../runtime'
import { addRangeGate, groupSamples, runStepOrDiscard } from './actions'
import { BarChart, LineChart } from './Chart'
import {
  barcodeChannels,
  firstProblem,
  fmtNum,
  looksLikeCytof,
  middleEllipsis,
  missingGaussParams,
  validateBeadForm,
  validateDebarcodeForm,
  validateGaussForm,
} from './qcLib'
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

export const beadChannels = (f: BeadForm): string[] =>
  f.channels
    .split(/[,\s]+/)
    .map((c) => c.trim())
    .filter(Boolean)

/** Bead channels a sample lacks; names match exactly or by prefix (Eu151 matches Eu151Di), as in the engine. */
export function missingBeadChannels(
  sample: { params: { name: string }[] } | undefined,
  wanted: string[],
): string[] {
  const have = (sample?.params ?? []).map((p) => p.name)
  return wanted.filter(
    (w) => !have.some((h) => h === w || h.toLowerCase().startsWith(w.toLowerCase())),
  )
}

export function beadRequest(f: BeadForm): Record<string, unknown> {
  return {
    config: {
      channels: beadChannels(f),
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
      <TabStrip label="CyTOF tools" tabs={SECTIONS} value={section} onChange={setSection} />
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

/** Runs one tool at a time; a failure is reported once (failed steps are taken back out). */
function useRunner(what: string) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const go = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
    } catch (e) {
      setMsg({ ok: false, text: `${what} failed: ${e instanceof Error ? e.message : String(e)}` })
    } finally {
      setBusy(false)
    }
  }
  return { busy, msg, setMsg, go }
}

/** One message line: the runner's own message, else a failure recorded on the step (e.g. on reload). */
function Status(props: {
  msg: { ok: boolean; text: string } | null
  stepError: string | undefined
  what: string
}) {
  if (props.msg) {
    return (
      <p className={props.msg.ok ? 'fsx-muted' : 'fsx-error'} role="status">
        {props.msg.text}
      </p>
    )
  }
  if (!props.stepError) return null
  return (
    <p className="fsx-error" role="alert">
      {props.what} failed: {props.stepError}
    </p>
  )
}

const names = (doc: { samples: Record<string, SampleDoc | undefined> }, ids: string[]) =>
  ids.map((id) => doc.samples[id]?.name ?? id).join(', ')

function Intro({ children }: { children: React.ReactNode }) {
  return <p className="fsx-muted fsq-intro">{children}</p>
}

function BeadSection({ sampleId }: { sampleId: string }) {
  const doc = useWorkspace((s) => s.doc)
  const [form] = useAtom(beadFormAtom)
  const { busy, msg, setMsg, go } = useRunner('Bead normalisation')
  const entry = useStepFor('bead', sampleId)
  const sample = doc.samples[sampleId]
  const all = groupSamples(doc, sampleId)
  const wanted = beadChannels(form)
  const lacking = (ids: string[]) =>
    ids.filter((id) => missingBeadChannels(doc.samples[id], wanted).length > 0)
  const missingHere = missingBeadChannels(sample, wanted)
  const problem =
    firstProblem(validateBeadForm(form)) ??
    (missingHere.length > 0
      ? `This sample has no ${missingHere.join(', ')} channel${missingHere.length === 1 ? '' : 's'}. Bead normalisation needs the EQ bead channels of a CyTOF file (set them in the inspector).`
      : null)
  const runOn = (ids: string[]) => {
    const bad = lacking(ids)
    if (bad.length > 0) {
      setMsg({
        ok: false,
        text: `Not run: ${names(doc, bad)} lack${bad.length === 1 ? 's' : ''} the bead channels ${wanted.join(', ')}.`,
      })
      return
    }
    void go(() => runStepOrDiscard('bead', 'Bead normalisation', ids, beadRequest(form)))
  }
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
          disabled={busy || !!entry || !!problem}
          title={sample?.name}
          onClick={() => runOn([sampleId])}
        >
          <Play size={13} /> Normalise {middleEllipsis(sample?.name ?? '', 28)}
        </button>
        <button
          type="button"
          className="fsx-btn"
          disabled={busy || !!entry || !!problem}
          title="Every sample in this sample's group"
          onClick={() => runOn(all)}
        >
          Normalise group ({all.length})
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
      {problem && !entry && <p className="fsx-error">{problem}</p>}
      <Status msg={msg} stepError={entry?.error} what="Bead normalisation" />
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

/** Reasons the chosen channels may not be barcode channels, known before running. */
function preflightReasons(sample: SampleDoc | undefined, channels: string[]): string[] {
  const out: string[] = []
  if (sample && !looksLikeCytof(sample.params)) {
    out.push('This sample does not look like mass cytometry data.')
  }
  const notMass = channels.filter((c) => sample?.params.find((p) => p.name === c)?.kind !== 'mass')
  if (notMass.length > 0) {
    const list = `${notMass.slice(0, 4).join(', ')}${notMass.length > 4 ? ', …' : ''}`
    out.push(
      notMass.length === channels.length
        ? `None of the selected channels is a mass channel (${list}).`
        : `${notMass.length} of the selected channels are not mass channels (${list}).`,
    )
  }
  return out
}

function DebarcodeSection({ sampleId }: { sampleId: string }) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [form, setForm] = useAtom(debarcodeFormAtom)
  const { busy, msg, setMsg, go } = useRunner('Debarcoding')
  const [confirm, setConfirm] = useState<{ ids: string[]; reasons: string[] } | null>(null)
  const entry = useStepFor('debarcode', sampleId)
  const sample = doc.samples[sampleId]
  const group = groupSamples(doc, sampleId)
  const problem = firstProblem(validateDebarcodeForm(form))
  const result: DebarcodeResult | undefined =
    entry?.result?.kind === 'debarcode'
      ? entry.result.value.find((v) => v.sampleId === sampleId)?.result
      : undefined
  const summary = (entry?.step.summary ?? null) as { accepted?: boolean } | null
  const doubtful = !!result?.quality && !result.quality.looks_barcoded && !summary?.accepted
  // kept although the channels or the result looked unreliable ("Debarcode anyway" / "Keep anyway")
  const lowConfidence = !!result && !!summary?.accepted
  // Pre-select the palladium (barcode) channels of a CyTOF file, as CATALYST does; with the
  // default n-choose-m key, n follows the number found.
  const found = barcodeChannels(sample?.params ?? [])
  const foundKey = found.join('|')
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per sample's channel set
  useEffect(() => {
    if (form.channels.length > 0 || found.length < 2) return
    setForm((f) => ({
      ...f,
      channels: found,
      ...(f.mode === 'choose' && found.length > f.m ? { n: found.length } : {}),
    }))
  }, [foundKey])

  const request = (): Record<string, unknown> => {
    const rows = parseKeyCsv(form.csv)
    const key = form.mode === 'choose' ? { n: form.n, m: form.m } : { rows }
    return {
      key,
      channels: form.channels,
      cofactor: form.cofactor,
      ...(form.autoSep ? {} : { sep_cutoff: form.sep }),
      ...(form.autoMahal ? {} : { mahal_cutoff: form.mahal }),
    }
  }
  const accept = (stepId: string) => {
    const prev = (doc.steps[stepId]?.summary ?? {}) as Record<string, unknown>
    dispatch({ type: 'updateStep', id: stepId, summary: { ...prev, accepted: true } })
  }
  const start = (ids: string[], confirmed: boolean) => {
    setConfirm(null)
    const reasons = preflightReasons(sample, form.channels)
    if (!confirmed && reasons.length > 0) {
      setConfirm({ ids, reasons })
      return
    }
    void go(async () => {
      const id = await runStepOrDiscard('debarcode', 'Debarcode', ids, request())
      if (confirmed) accept(id)
    })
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
          disabled={busy || !!entry || !!problem}
          title={sample?.name}
          onClick={() => start([sampleId], false)}
        >
          <Play size={13} /> Debarcode {middleEllipsis(sample?.name ?? '', 28)}
        </button>
        <button
          type="button"
          className="fsx-btn"
          disabled={busy || !!entry || !!problem}
          title="Every sample in this sample's group"
          onClick={() => start(group, false)}
        >
          Debarcode group ({group.length})
        </button>
        {entry && (
          <>
            <button type="button" className="fsx-btn" onClick={() => removeStep(entry.step.id)}>
              <Undo2 size={13} /> Remove results
            </button>
            <button
              type="button"
              className="fsx-btn"
              disabled={!result || doubtful}
              onClick={() => {
                if (!result) return
                const out: string[] = []
                result.counts.forEach((c, i) => {
                  if (c > 0) {
                    const name = `Barcode ${i + 1}${lowConfidence ? ' (low confidence)' : ''}`
                    const r = addRangeGate(sampleId, name, 'Barcode', [i + 0.5, i + 1.5])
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
      {problem && !entry && (
        <p className="fsx-error">Check the debarcoding settings in the inspector: {problem}</p>
      )}
      {confirm && (
        <div className="fsq-confirm" role="alertdialog" aria-label="Check barcode channels">
          <strong>
            <AlertTriangle size={13} aria-hidden /> These channels may not be barcode channels
          </strong>
          <ul>
            {confirm.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <span className="fsx-muted">
            Debarcoding data that is not barcoded still assigns events to barcodes, so the yields
            would not mean anything.
          </span>
          <div className="fsx-toolbar">
            <button type="button" className="fsx-btn" onClick={() => start(confirm.ids, true)}>
              Debarcode anyway
            </button>
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              onClick={() => setConfirm(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      <Status msg={msg} stepError={entry?.error} what="Debarcoding" />
      {result && entry && doubtful && (
        <div className="fsq-confirm" role="alertdialog" aria-label="Debarcoding looks unreliable">
          <strong>
            <AlertTriangle size={13} aria-hidden /> The selected channels do not look like barcode
            channels
          </strong>
          <ul>
            {(result.quality?.warnings ?? []).map((w) => (
              <li key={w}>{w}.</li>
            ))}
          </ul>
          <span className="fsx-muted">
            Yields are hidden until you confirm. Check the key and the channel order in the
            inspector.
          </span>
          <div className="fsx-toolbar">
            <button type="button" className="fsx-btn" onClick={() => accept(entry.step.id)}>
              Keep results anyway
            </button>
            <button
              type="button"
              className="fsx-btn fsx-btn-primary"
              onClick={() => removeStep(entry.step.id)}
            >
              Discard results
            </button>
          </div>
        </div>
      )}
      {lowConfidence && (
        <div className="fsq-lowconf" role="note" data-testid="debarcode-low-confidence">
          <AlertTriangle size={13} aria-hidden /> Low confidence: these results were kept although
          the channels did not look like barcode channels
          {result?.quality?.warnings?.length ? ` (${result.quality.warnings.join('; ')})` : ''}.
          Treat the yields with care; gates made from them are marked "(low confidence)".
        </div>
      )}
      {result && !doubtful && <DebarcodeResultView sampleId={sampleId} r={result} />}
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
        {r.quality && (
          <div
            className="fsq-card"
            title="Median gap between positive and negative barcode channels"
          >
            <span className="fsq-card-k">Median separation</span>
            <span className="fsq-card-v fs-num">{r.quality.median_separation.toFixed(2)}</span>
          </div>
        )}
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
  const { busy, msg, setMsg, go } = useRunner('Gaussian filter')
  const entry = useStepFor('gauss', sampleId)
  const sample = doc.samples[sampleId]
  const group = groupSamples(doc, sampleId)
  const missingHere = missingGaussParams(sample?.params ?? [])
  const problem =
    firstProblem(validateGaussForm(form)) ??
    (missingHere.length > 0
      ? `The Gaussian filter needs the CyTOF (Helios) pulse parameters Event_length, Center, Offset, Width and Residual. This sample has no ${missingHere.join(', ')}, so it does not look like a CyTOF file.`
      : null)
  const runOn = (ids: string[]) => {
    const bad = ids.filter((id) => missingGaussParams(doc.samples[id]?.params ?? []).length > 0)
    if (bad.length > 0) {
      setMsg({
        ok: false,
        text: `Not run: ${names(doc, bad)} lack${bad.length === 1 ? 's' : ''} the Gaussian pulse parameters (not CyTOF data).`,
      })
      return
    }
    void go(() => runStepOrDiscard('gauss', 'GaussOK', ids, request()))
  }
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
          disabled={busy || !!entry || !!problem}
          title={sample?.name}
          onClick={() => runOn([sampleId])}
        >
          <Play size={13} /> Filter {middleEllipsis(sample?.name ?? '', 28)}
        </button>
        <button
          type="button"
          className="fsx-btn"
          disabled={busy || !!entry || !!problem}
          title="Every sample in this sample's group"
          onClick={() => runOn(group)}
        >
          Filter group ({group.length})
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
      {problem && !entry && (
        <p className="fsx-error" role="alert">
          {problem}
        </p>
      )}
      <Status msg={msg} stepError={entry?.error} what="Gaussian filter" />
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
