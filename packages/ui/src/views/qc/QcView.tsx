import type { QcReport } from '@flowstate/engine'
import { useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { AlertTriangle, CheckCircle2, Filter, Play, XOctagon } from 'lucide-react'
import { useMemo, useState } from 'react'
import '../../project/ui.css'
import { useRuntime, useSteps } from '../../runtime'
import { selectedSampleAtom, viewAtom } from '../../shell/atoms'
import { addRangeGate, runQc } from './actions'
import { LineChart } from './Chart'
import { CytofPanel } from './CytofPanel'
import { useQcTab } from './hooks'
import {
  bands,
  fmtNum,
  latestQc,
  looksLikeCytof,
  pctRemoved,
  type Severity,
  severity,
} from './qcLib'
import { qcFormAtom, qcTabAtom } from './state'
import './qc.css'

export function SeverityChip({ pct }: { pct: number }) {
  const s: Severity = severity(pct)
  const Icon = s === 'good' ? CheckCircle2 : s === 'warn' ? AlertTriangle : XOctagon
  return (
    <span
      className={`fsx-chip ${s === 'good' ? 'fsx-chip-ok' : s === 'warn' ? 'fsx-chip-warn' : 'fsx-chip-bad'}`}
    >
      <Icon size={12} aria-hidden /> {pct.toFixed(1)}% removed
    </span>
  )
}

export function QcView() {
  const doc = useWorkspace((s) => s.doc)
  const results = useSteps((s) => s.results)
  const status = useSteps((s) => s.status)
  const ready = useRuntime((s) => s.engineIds)
  const [selected, setSelected] = useAtom(selectedSampleAtom)
  const setTab = useSetAtom(qcTabAtom)
  const [form] = useAtom(qcFormAtom)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const samples = doc.sampleOrder.flatMap((id) => (doc.samples[id] ? [doc.samples[id]] : []))
  const sel = samples.find((s) => s.id === selected) ?? samples[0]
  const cytof = sel ? looksLikeCytof(sel.params) : false
  const tab = useQcTab()
  const rows = useMemo(
    () => samples.map((s) => ({ s, qc: latestQc(doc, results, s.id) })),
    [samples, doc, results],
  )

  const run = async (ids: string[]) => {
    setBusy(true)
    setMessage(null)
    try {
      await runQc(ids, form)
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }

  const gateGood = async () => {
    if (!sel) return
    const group = doc.samples[sel.id]?.groupId
    const lacking = samples.filter((s) => s.groupId === group && !latestQc(doc, results, s.id))
    if (lacking.length > 0) await run(lacking.map((s) => s.id))
    const r = addRangeGate(sel.id, 'QC pass', 'QC', [0.5, null])
    setMessage({ ok: r.ok, text: r.message })
  }

  if (samples.length === 0) {
    return (
      <div className="fs-empty">
        <h2>QC &amp; CyTOF</h2>
        <p>
          Import FCS files in the Workspace view to check them for flow-rate, signal and margin
          problems.
        </p>
      </div>
    )
  }

  return (
    <div className="fsq">
      <aside className="fsq-list" aria-label="Samples">
        <div className="fsx-toolbar">
          <button
            type="button"
            className="fsx-btn fsx-btn-primary"
            disabled={busy || samples.length === 0}
            onClick={() => void run(samples.map((s) => s.id))}
            title="Run QC on every sample"
          >
            <Play size={13} /> QC all
          </button>
        </div>
        <ul>
          {rows.map(({ s, qc }) => (
            <li key={s.id}>
              <button
                type="button"
                className="fsq-sample"
                aria-current={sel?.id === s.id ? 'true' : undefined}
                onClick={() => setSelected(s.id)}
              >
                <span className="fsq-sample-name">{s.name}</span>
                {qc ? (
                  <SeverityChip pct={pctRemoved(qc.report)} />
                ) : (
                  <span className="fsx-chip">not run</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <section className="fsq-main" aria-label="QC results">
        <div className="fsx-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'qc'}
            className="fsx-tab"
            onClick={() => setTab('qc')}
          >
            Quality control
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'cytof'}
            className="fsx-tab"
            onClick={() => setTab('cytof')}
          >
            CyTOF tools{cytof ? ' ●' : ''}
          </button>
        </div>
        {tab === 'qc' && sel && (
          <QcPanel
            sampleId={sel.id}
            busy={busy}
            running={status}
            onRun={() => void run([sel.id])}
            onGate={() => void gateGood()}
            engineReady={!!ready[sel.id]}
          />
        )}
        {tab === 'cytof' && sel && <CytofPanel sampleId={sel.id} />}
        {message && (
          <p className={message.ok ? 'fsx-muted' : 'fsx-error'} role="status">
            {message.text}
          </p>
        )}
      </section>
    </div>
  )
}

function QcPanel(props: {
  sampleId: string
  busy: boolean
  running: Record<string, string>
  engineReady: boolean
  onRun: () => void
  onGate: () => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const results = useSteps((s) => s.results)
  const errors = useSteps((s) => s.errors)
  const setView = useSetAtom(viewAtom)
  const setSelected = useSetAtom(selectedSampleAtom)
  const [showAll, setShowAll] = useState(false)
  const qc = latestQc(doc, results, props.sampleId)
  const sample = doc.samples[props.sampleId]
  const stepErr = doc.stepOrder
    .map((id) =>
      doc.steps[id]?.kind === 'qc' && doc.steps[id]?.sampleIds.includes(props.sampleId)
        ? errors[id]
        : undefined,
    )
    .find(Boolean)
  const running = doc.stepOrder.some(
    (id) =>
      doc.steps[id]?.kind === 'qc' &&
      props.running[id] === 'running' &&
      doc.steps[id]?.sampleIds.includes(props.sampleId),
  )

  const openGating = () => {
    setSelected(props.sampleId)
    setView('gating')
  }

  return (
    <div className="fsq-body">
      <div className="fsx-toolbar">
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={props.busy || !props.engineReady}
          onClick={props.onRun}
        >
          <Play size={13} /> {qc ? 'Re-run QC' : 'Run QC'} on {sample?.name}
        </button>
        <button
          type="button"
          className="fsx-btn"
          disabled={props.busy || !props.engineReady}
          onClick={props.onGate}
          title="Adds a range gate on the QC column to this sample's group"
        >
          <Filter size={13} /> Gate good events
        </button>
        <span className="fsx-spacer" />
        {(props.busy || running) && (
          <span className="fsx-muted" role="status">
            Running…
          </span>
        )}
      </div>
      {stepErr && (
        <p className="fsx-error" role="alert">
          {stepErr}
        </p>
      )}
      {!qc && !stepErr && (
        <div className="fsq-empty">
          <p>
            QC looks for flow-rate disturbances, signal drift, saturated (margin) events and
            doublets. It writes a<code> QC </code> column (1 keep, 0 flagged); nothing is deleted.
            Settings are in the inspector.
          </p>
        </div>
      )}
      {qc && <Report report={qc.report} onOpenGating={openGating} all={showAll} />}
      {qc && (
        <details className="fsq-showall">
          <summary>Show chart data as a table</summary>
          <TableView report={qc.report} />
        </details>
      )}
      {qc && Object.keys(qc.report.channel_medians).length > 12 && (
        <button
          type="button"
          className="fsx-btn fsx-btn-ghost"
          onClick={() => setShowAll(!showAll)}
        >
          {showAll
            ? 'Show fewer channels'
            : `Show all ${Object.keys(qc.report.channel_medians).length} channels`}
        </button>
      )}
    </div>
  )
}

function Report({
  report,
  onOpenGating,
  all,
}: {
  report: QcReport
  onOpenGating: () => void
  all: boolean
}) {
  const pct = pctRemoved(report)
  const reasons = [
    ['Flow rate', report.by_reason.flow_rate ?? 0],
    ['Signal drift', report.by_reason.signal ?? 0],
    ['Margin events', report.by_reason.margin ?? 0],
    ['Doublets', report.by_reason.doublet ?? 0],
  ] as const
  const flowBands = bands(report, 'flow_rate')
  const sigBands = bands(report, 'signal')
  const channels = Object.entries(report.channel_medians)
  return (
    <>
      <div className="fsq-cards" data-testid="qc-report">
        <div className="fsq-card">
          <span className="fsq-card-k">Events</span>
          <span className="fsq-card-v fs-num">{report.n_events.toLocaleString()}</span>
        </div>
        <div className="fsq-card">
          <span className="fsq-card-k">Removed</span>
          <span className="fsq-card-v fs-num">{report.n_removed.toLocaleString()}</span>
          <SeverityChip pct={pct} />
        </div>
        {reasons.map(([label, n]) => (
          <div className="fsq-card" key={label}>
            <span className="fsq-card-k">{label}</span>
            <span className="fsq-card-v fs-num">{n.toLocaleString()}</span>
            <span className="fsx-muted fs-num">
              {report.n_events ? ((100 * n) / report.n_events).toFixed(1) : '0.0'}%
            </span>
          </div>
        ))}
      </div>
      {report.warnings.length > 0 && (
        <ul className="fsq-warnings" aria-label="QC warnings">
          {report.warnings.map((w) => (
            <li key={w}>
              <AlertTriangle size={13} aria-hidden /> {w}
            </li>
          ))}
        </ul>
      )}
      {report.flow_rate.bin_centers.length > 0 ? (
        <figure className="fsq-fig">
          <figcaption>
            Flow rate over time{' '}
            <span className="fsx-muted">events per second, hatched = flagged</span>
          </figcaption>
          <LineChart
            title="Flow rate over time"
            series={[
              { label: 'Flow rate', xs: report.flow_rate.bin_centers, ys: report.flow_rate.rates },
            ]}
            bands={flowBands}
            bandLabel="Flagged for flow rate (click to open in Gating)"
            onBandClick={onOpenGating}
            xLabel="Time (s)"
            yLabel="events/s"
            zeroBased
          />
        </figure>
      ) : (
        <p className="fsx-muted">No Time channel, so flow-rate and drift checks were skipped.</p>
      )}
      {channels.length > 0 && (
        <figure className="fsq-fig">
          <figcaption>
            Median signal over time{' '}
            <span className="fsx-muted">per channel, hatched = flagged drift</span>
          </figcaption>
          <div className="fsq-multiples">
            {(all ? channels : channels.slice(0, 12)).map(([name, ys]) => (
              <div key={name} className="fsq-multiple">
                <span className="fsq-multiple-title">{name}</span>
                <LineChart
                  title={`${name} median over time`}
                  series={[{ label: name, xs: report.signal_bin_centers.slice(0, ys.length), ys }]}
                  bands={sigBands}
                  bandLabel="Flagged for drift (click to open in Gating)"
                  onBandClick={onOpenGating}
                  xLabel="t"
                  yLabel="median"
                  width={240}
                  height={96}
                  compact
                />
              </div>
            ))}
          </div>
        </figure>
      )}
    </>
  )
}

function TableView({ report }: { report: QcReport }) {
  const flagged = bands(report, 'flow_rate')
  const isFlagged = (t: number) => flagged.some((b) => t >= b.x0 && t <= b.x1)
  return (
    <div className="fsx-scroll fsq-table">
      <table className="fsx-ws-table" aria-label="Flow rate by time">
        <thead>
          <tr>
            <th className="fsx-r">Time (s)</th>
            <th className="fsx-r">Events/s</th>
            <th>Flagged</th>
          </tr>
        </thead>
        <tbody>
          {report.flow_rate.bin_centers.slice(0, 300).map((t, i) => (
            <tr key={t}>
              <td className="fsx-r fs-num">{fmtNum(t)}</td>
              <td className="fsx-r fs-num">{fmtNum(report.flow_rate.rates[i] ?? 0)}</td>
              <td>{isFlagged(t) ? 'flow rate' : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
