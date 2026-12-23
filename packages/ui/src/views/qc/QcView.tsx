import type { QcReport } from '@flowstate/engine'
import { useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  Filter,
  Play,
  XOctagon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { commands } from '../../commands/registry'
import { EmptyState, PanelHeader, TabStrip } from '../../design-system/components'
import '../../project/ui.css'
import { downloadBlob } from '../../export/download'
import { useRuntime, useSteps } from '../../runtime'
import { selectedGateAtom, selectedPopAtom, selectedSampleAtom, viewAtom } from '../../shell/atoms'
import { unmapCommand } from '../gating/lib'
import { addRangeGate, groupSamples, runQc, timePlotView } from './actions'
import { LineChart } from './Chart'
import { CytofPanel } from './CytofPanel'
import { useQcTab } from './hooks'
import {
  bands,
  driftChannels,
  firstProblem,
  fmtNum,
  latestQc,
  looksLikeCytof,
  middleEllipsis,
  pctRemoved,
  qcReportCsv,
  type Severity,
  severity,
  validateQcForm,
} from './qcLib'
import { qcFormAtom, qcTabAtom } from './state'
import './qc.css'
import { groupLabel } from '../workspace/samples'

export function SeverityChip({ pct }: { pct: number }) {
  const s: Severity = severity(pct)
  const Icon = s === 'good' ? CheckCircle2 : s === 'warn' ? AlertTriangle : XOctagon
  return (
    <span
      className={`fsx-chip ${s === 'good' ? 'fsx-chip-ok' : s === 'warn' ? 'fsx-chip-warn' : 'fsx-chip-bad'}`}
      title="Share of events flagged by QC. Flagged events are kept; gate on the QC column to leave them out."
    >
      <Icon size={12} aria-hidden /> {pct.toFixed(1)}% flagged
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
  const setView = useSetAtom(viewAtom)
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
  const group = sel ? groupSamples(doc, sel.id) : []
  const groupName = sel ? groupLabel(doc.groups[sel.groupId]?.name ?? '') || undefined : undefined
  const problem = firstProblem(validateQcForm(form))
  const selId = sel?.id
  // messages belong to the sample they were about
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the sample changes
  useEffect(() => setMessage(null), [selId])

  const run = async (ids: string[]) => {
    if (problem) return
    setBusy(true)
    setMessage(null)
    try {
      await runQc(ids, form)
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e)
      setMessage({ ok: false, text: `QC failed: ${text} The previous report, if any, was kept.` })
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

  // Palette command while this view is open (the shell navigates here and runs it).
  const live = useRef({ run, sel, busy, problem, ready })
  live.current = { run, sel, busy, problem, ready }
  useEffect(
    () =>
      commands.register({
        id: 'qc.run',
        title: 'Run QC on selected sample',
        group: 'Analysis',
        when: () => {
          const l = live.current
          return !!l.sel && !l.busy && !l.problem && !!l.ready[l.sel.id]
        },
        run: () => {
          const l = live.current
          if (l.sel) void l.run([l.sel.id])
        },
      }),
    [],
  )

  if (samples.length === 0) {
    return (
      <EmptyState
        icon={BarChart3}
        title="No samples yet"
        hint="Import FCS files to check them for flow-rate, signal and margin problems."
        action={{ label: 'Go to Workspace', onClick: () => setView('workspace') }}
      />
    )
  }

  return (
    <div className="fsq">
      <aside className="fsq-list" aria-label="Samples">
        <PanelHeader title="Samples">
          <button
            type="button"
            className="fsx-btn"
            disabled={busy || group.length === 0 || !!problem}
            onClick={() => void run(group)}
            title={
              problem ??
              `Run QC on every sample in ${groupName ? `“${groupName}”` : 'the workspace'}`
            }
          >
            <Play size={13} /> QC {groupName ? 'group' : 'all'} ({group.length})
          </button>
        </PanelHeader>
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
        <div className="fsq-tabs">
          <TabStrip
            label="QC and CyTOF"
            tabs={[
              ['qc', 'Quality control'],
              ['cytof', `CyTOF tools${cytof ? ' ●' : ''}`],
            ]}
            value={tab}
            onChange={setTab}
          />
        </div>
        {tab === 'qc' && sel && (
          <QcPanel
            sampleId={sel.id}
            busy={busy}
            running={status}
            onRun={() => void run([sel.id])}
            onGate={() => void gateGood()}
            engineReady={!!ready[sel.id]}
            problem={problem}
            message={message}
            groupSize={group.length}
            onExport={(scope) => {
              const ids = new Set(scope === 'group' ? group : [sel.id])
              const reports = rows.flatMap(({ s, qc }) =>
                qc && ids.has(s.id) ? [{ sample: s.name, report: qc.report }] : [],
              )
              const base =
                scope === 'group' ? (groupName ?? 'group') : sel.name.replace(/\.fcs$/i, '')
              const file = `qc_report_${base.replace(/[^\w.-]+/g, '_')}.csv`
              downloadBlob(file, new Blob([qcReportCsv(reports)], { type: 'text/csv' }))
            }}
            canExport={(scope) =>
              rows.some(
                (r) => r.qc && (scope === 'group' ? group.includes(r.s.id) : r.s.id === sel.id),
              )
            }
          />
        )}
        {tab === 'cytof' && sel && <CytofPanel sampleId={sel.id} />}
      </section>
    </div>
  )
}

type ExportScope = 'sample' | 'group'

function QcPanel(props: {
  sampleId: string
  busy: boolean
  running: Record<string, string>
  engineReady: boolean
  problem: string | null
  message: { ok: boolean; text: string } | null
  canExport: (scope: ExportScope) => boolean
  groupSize: number
  onRun: () => void
  onGate: () => void
  onExport: (scope: ExportScope) => void
}) {
  const [scope, setScope] = useState<ExportScope>('sample')
  const doc = useWorkspace((s) => s.doc)
  const results = useSteps((s) => s.results)
  const errors = useSteps((s) => s.errors)
  const setView = useSetAtom(viewAtom)
  const setSelected = useSetAtom(selectedSampleAtom)
  const setSelPop = useSetAtom(selectedPopAtom)
  const setSelGate = useSetAtom(selectedGateAtom)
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

  /** Gating on this sample; with `channel` (or any Time plot asked for), on channel x Time at the root. */
  const openGating = (channel?: string) => {
    const t = timePlotView(doc, props.sampleId, channel)
    if (t && sample) {
      useWorkspace.getState().dispatch(unmapCommand(sample, t.cmd))
      setSelPop(null)
      setSelGate(null)
    }
    setSelected(props.sampleId)
    setView('gating')
  }

  return (
    <div className="fsq-body">
      <div className="fsx-toolbar">
        <button
          type="button"
          className="fsx-btn fsx-btn-primary"
          disabled={props.busy || !props.engineReady || !!props.problem}
          onClick={props.onRun}
          title={sample?.name}
        >
          <Play size={13} /> {qc ? 'Re-run QC' : 'Run QC'} on{' '}
          {middleEllipsis(sample?.name ?? '', 28)}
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
        <select
          className="fsx-select"
          aria-label="Samples to export"
          value={scope}
          onChange={(e) => setScope(e.target.value as ExportScope)}
        >
          <option value="sample">This sample</option>
          <option value="group">{`All samples in group (${props.groupSize})`}</option>
        </select>
        <button
          type="button"
          className="fsx-btn"
          disabled={!props.canExport(scope)}
          onClick={() => props.onExport(scope)}
          title={
            scope === 'sample'
              ? 'Per-reason counts and flagged time bins of this sample'
              : "Per-reason counts and flagged time bins of every sample in this sample's group with a QC report"
          }
        >
          <Download size={13} /> Export CSV
        </button>
        <span className="fsx-spacer" />
        {(props.busy || running) && (
          <span className="fsx-muted" role="status">
            Running…
          </span>
        )}
      </div>
      {props.problem && (
        <p className="fsx-error" role="alert">
          Check the QC settings in the inspector: {props.problem}
        </p>
      )}
      {props.message ? (
        <p className={props.message.ok ? 'fsx-muted' : 'fsx-error'} role="status">
          {props.message.text}
        </p>
      ) : (
        stepErr && (
          <p className="fsx-error" role="alert">
            QC failed: {stepErr}
          </p>
        )
      )}
      {!qc && !stepErr && (
        <div className="fsq-empty">
          <p>
            QC looks for flow-rate disturbances, signal drift, saturated (margin) events and
            doublets. It writes a<code> QC </code> column (1 keep, 0 flagged); nothing is deleted
            (flagged events are kept). Settings are in the inspector.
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
  onOpenGating: (channel?: string) => void
  all: boolean
}) {
  const pct = pctRemoved(report)
  const sev = severity(pct)
  // a check that could not run (no Time channel, no FSC-H) reports 0 flagged events, which would
  // read as "passed": the engine says which were skipped in its warnings
  const skipped = (what: RegExp) => report.warnings.some((w) => what.test(w))
  const reasons = [
    ['Flow rate', report.by_reason.flow_rate ?? 0, skipped(/flow-rate.*skipped/)],
    ['Signal drift', report.by_reason.signal ?? 0, skipped(/signal-stability.*skipped/)],
    ['Margin events', report.by_reason.margin ?? 0, skipped(/no channels to margin-check/)],
    ['Doublets', report.by_reason.doublet ?? 0, skipped(/doublet check; it was skipped/)],
  ] as const
  const flowBands = bands(report, 'flow_rate')
  const drifted = driftChannels(report)
  // channels with drift first, so they are among the charts shown by default
  const channels = Object.entries(report.channel_medians).sort(
    ([a], [b]) => Number(drifted.includes(b)) - Number(drifted.includes(a)),
  )
  return (
    <>
      <div className="fsq-cards" data-testid="qc-report">
        <div className="fsq-card">
          <span className="fsq-card-k">Events</span>
          <span className="fsq-card-v fs-num">{report.n_events.toLocaleString()}</span>
        </div>
        <div className="fsq-card">
          <span
            className="fsq-card-k"
            title="Events flagged for any reason; nothing is deleted. A reason can flag the same event as another, so the reasons below can add to more than this."
          >
            Flagged
          </span>
          <span className="fsq-card-v fs-num">{report.n_removed.toLocaleString()}</span>
          <SeverityChip pct={pct} />
        </div>
        {reasons.map(([label, n, notRun]) => (
          <div className="fsq-card" key={label} data-skipped={notRun || undefined}>
            <span className="fsq-card-k">{label}</span>
            {notRun ? (
              <>
                <span className="fsq-card-v fsx-muted">–</span>
                <span
                  className="fsx-muted"
                  title="This check could not run on this sample; see below"
                >
                  not checked
                </span>
              </>
            ) : (
              <>
                <span className="fsq-card-v fs-num">{n.toLocaleString()}</span>
                <span className="fsx-muted fs-num">
                  {report.n_events ? ((100 * n) / report.n_events).toFixed(1) : '0.0'}%
                </span>
              </>
            )}
          </div>
        ))}
      </div>
      {sev !== 'good' && (
        <div className={`fsq-review ${sev === 'bad' ? 'is-bad' : ''}`} data-testid="qc-review">
          <p>
            <strong>{pct.toFixed(1)}% of events are flagged.</strong> They are still in every count
            and plot. Check the run against Time and, if a stretch looks wrong (a clog, a bubble, a
            pause), draw a gate that leaves it out: QC never removes events for you.
          </p>
          <div className="fsq-review-actions">
            <button
              type="button"
              className="fsx-btn"
              onClick={() => onOpenGating()}
              data-testid="qc-open-time"
            >
              <Filter size={13} /> Open channel × Time in Gating
            </button>
            {drifted.slice(0, 6).map((c) => (
              <button
                key={c}
                type="button"
                className="fsx-btn"
                onClick={() => onOpenGating(c)}
                title={`Open ${c} against Time in Gating`}
              >
                {c} × Time
              </button>
            ))}
          </div>
        </div>
      )}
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
            bandLabel="Flagged for flow rate (click to open against Time in Gating)"
            onBandClick={() => onOpenGating()}
            xLabel="Time (s)"
            yLabel="events/s"
            zeroBased
          />
        </figure>
      ) : (
        // said once: the warnings above already name a missing Time channel
        !skipped(/Time channel/) && (
          <p className="fsx-muted">No Time channel, so flow-rate and drift checks were skipped.</p>
        )
      )}
      {channels.length > 0 && (
        <figure className="fsq-fig">
          <figcaption>
            Signal level over time{' '}
            <span className="fsx-muted">
              per channel (trimmed mean per time bin), hatched = drift in that channel
            </span>
            {drifted.length > 0 && (
              <span className="fsq-drift-channels" data-testid="qc-drift-channels">
                {' '}
                Drift in {drifted.join(', ')}.
              </span>
            )}
          </figcaption>
          <div className="fsq-multiples">
            {(all ? channels : channels.slice(0, 12)).map(([name, ys]) => (
              <div key={name} className="fsq-multiple">
                <span className="fsq-multiple-title">{name}</span>
                <LineChart
                  title={`${name} signal level over time`}
                  series={[{ label: name, xs: report.signal_bin_centers.slice(0, ys.length), ys }]}
                  bands={bands(report, 'signal', name)}
                  bandLabel={`Flagged for drift (click to open ${name} against Time in Gating)`}
                  onBandClick={() => onOpenGating(name)}
                  xLabel="Time (s)"
                  yLabel="level"
                  width={240}
                  height={110}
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
