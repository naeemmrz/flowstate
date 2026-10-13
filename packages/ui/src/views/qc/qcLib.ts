import type { QcReport } from '@flowstate/engine'
import type { StepDoc, WorkspaceDoc } from '@flowstate/state'
import type { StepResult } from '../../runtime'

/** Editable QC settings; `qcParams` turns them into the serde shape of `flowstate_qc::QcParams`. */
export interface QcForm {
  flowRate: boolean
  signal: boolean
  margin: boolean
  doublet: boolean
  binEvents: number
  flowK: number
  flowMinRelDev: number
  signalBinEvents: number
  signalK: number
  marginHigh: boolean
  marginScatterLow: boolean
  marginFluorLow: boolean
  doubletK: number
}

export const DEFAULT_QC_FORM: QcForm = {
  flowRate: true,
  signal: true,
  margin: true,
  doublet: true,
  binEvents: 100,
  flowK: 4,
  flowMinRelDev: 0.3,
  signalBinEvents: 200,
  signalK: 4,
  marginHigh: true,
  marginScatterLow: true,
  marginFluorLow: false,
  doubletK: 3.5,
}

export function qcParams(f: QcForm): Record<string, unknown> {
  return {
    flow_rate: f.flowRate,
    signal: f.signal,
    margin: f.margin,
    doublet: f.doublet,
    flow_binning: { mode: 'events', n: Math.max(10, Math.round(f.binEvents)) },
    flow_k: f.flowK,
    flow_min_rel_dev: f.flowMinRelDev,
    signal_bin_events: Math.max(20, Math.round(f.signalBinEvents)),
    signal_k: f.signalK,
    margin_high: f.marginHigh,
    margin_scatter_low: f.marginScatterLow,
    margin_fluor_low: f.marginFluorLow,
    doublet_k: f.doubletK,
  }
}

export type Severity = 'good' | 'warn' | 'bad'

export const pctRemoved = (r: Pick<QcReport, 'n_events' | 'n_removed'>): number =>
  r.n_events === 0 ? 0 : (100 * r.n_removed) / r.n_events

/** Traffic light on the share of events removed: under 5% good, under 20% worth a look, else bad. */
export function severity(pct: number): Severity {
  return pct < 5 ? 'good' : pct < 20 ? 'warn' : 'bad'
}

export interface Band {
  x0: number
  x1: number
}

/** Merge adjacent flagged bins of one reason into time ranges. */
export function bands(report: QcReport, reason: string): Band[] {
  const flagged = report.flagged_bins
    .filter((b) => b.reason === reason)
    .map((b) => ({ x0: b.start_s, x1: b.end_s }))
    .sort((a, b) => a.x0 - b.x0)
  const out: Band[] = []
  for (const b of flagged) {
    const last = out.at(-1)
    if (last && b.x0 <= last.x1 + 1e-9) last.x1 = Math.max(last.x1, b.x1)
    else out.push({ ...b })
  }
  return out
}

/** The most recent QC step that covers a sample, with that sample's report. */
export function latestQc(
  doc: WorkspaceDoc,
  results: Record<string, StepResult>,
  sampleId: string,
): { step: StepDoc; report: QcReport } | null {
  for (const id of [...doc.stepOrder].reverse()) {
    const step = doc.steps[id]
    if (step?.kind !== 'qc') continue
    const idx = step.sampleIds.indexOf(sampleId)
    const res = results[id]
    if (idx < 0 || res?.kind !== 'qc') continue
    const report = res.value[idx]?.report
    if (report) return { step, report }
  }
  return null
}

/** Nice axis ticks (1, 2, 5 × 10^k). */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return [lo]
  const raw = (hi - lo) / Math.max(1, count)
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw
  const out: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) {
    out.push(Math.abs(v) < step * 1e-9 ? 0 : v)
  }
  return out
}

export const fmtNum = (v: number): string => {
  const a = Math.abs(v)
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`
  if (a >= 1e4) return `${(v / 1e3).toFixed(0)}K`
  if (a >= 100) return v.toFixed(0)
  if (a >= 1) return v.toFixed(1)
  return v.toPrecision(2)
}

/** Does this sample look like mass cytometry? */
export const looksLikeCytof = (params: { kind: string }[]): boolean =>
  params.filter((p) => p.kind === 'mass').length >= 5

/** Barcode range gates need a column on every sample of the group; list the ones that lack it. */
export function samplesMissingParam(doc: WorkspaceDoc, groupId: string, param: string): string[] {
  return doc.sampleOrder.filter((id) => {
    const s = doc.samples[id]
    return s?.groupId === groupId && !s.params.some((p) => p.name === param)
  })
}
