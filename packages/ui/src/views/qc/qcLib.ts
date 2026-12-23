import type { QcReport } from '@flowstate/engine'
import type { StepDoc, WorkspaceDoc } from '@flowstate/state'
import { plainCell } from '../../export/svgText'
import type { StepResult } from '../../runtime'
import type { BeadForm, DebarcodeForm, GaussForm } from './state'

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

/** Traffic light on the share of events flagged: under 5% good, under 20% worth a look, else bad. */
export function severity(pct: number): Severity {
  return pct < 5 ? 'good' : pct < 20 ? 'warn' : 'bad'
}

/** QC flag of a sample for tables and reports: `pass` (under 5% of events flagged) or `review`. */
export const qcFlag = (r: Pick<QcReport, 'n_events' | 'n_removed'>): 'pass' | 'review' =>
  severity(pctRemoved(r)) === 'good' ? 'pass' : 'review'

export interface Band {
  x0: number
  x1: number
}

/**
 * Merge adjacent flagged bins of one reason into time ranges; with `channel`, only the bins that
 * channel is responsible for (bins that name no channel, from older reports, count for all).
 */
export function bands(report: QcReport, reason: string, channel?: string): Band[] {
  const flagged = report.flagged_bins
    .filter(
      (b) =>
        b.reason === reason &&
        (channel === undefined || !b.channels?.length || b.channels.includes(channel)),
    )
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
/** Channels named by any drift flag, in report order. */
export function driftChannels(report: QcReport): string[] {
  const out = new Set<string>()
  for (const b of report.flagged_bins)
    if (b.reason === 'signal') for (const c of b.channels ?? []) out.add(c)
  return [...out]
}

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

/** QC flag per sample id (only samples with a QC report). */
export function qcFlags(
  doc: WorkspaceDoc,
  results: Record<string, StepResult>,
  sampleIds: string[],
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const id of sampleIds) {
    const q = latestQc(doc, results, id)
    if (q) out[id] = qcFlag(q.report)
  }
  return out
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

/** Inline problems with the QC settings, keyed by form field ("" = whole form). Empty = valid. */
export function validateQcForm(f: QcForm): Partial<Record<keyof QcForm | '', string>> {
  const out: Partial<Record<keyof QcForm | '', string>> = {}
  const positive = (k: keyof QcForm, v: number, what: string, max = 50) => {
    if (!Number.isFinite(v)) out[k] = `Enter a number for ${what}.`
    else if (v <= 0) out[k] = `${what[0]?.toUpperCase()}${what.slice(1)} must be greater than 0.`
    else if (v > max) out[k] = `${what[0]?.toUpperCase()}${what.slice(1)} must be at most ${max}.`
  }
  const bins = (k: keyof QcForm, v: number, min: number) => {
    if (!Number.isFinite(v)) out[k] = 'Enter a number of events.'
    else if (!Number.isInteger(v)) out[k] = 'Use a whole number of events.'
    else if (v < min) out[k] = `Use at least ${min} events per bin.`
    else if (v > 1_000_000) out[k] = 'Use at most 1,000,000 events per bin.'
  }
  if (f.flowRate) {
    bins('binEvents', f.binEvents, 10)
    positive('flowK', f.flowK, 'the flow-rate threshold')
    if (!Number.isFinite(f.flowMinRelDev)) out.flowMinRelDev = 'Enter a number.'
    else if (f.flowMinRelDev < 0) out.flowMinRelDev = 'The minimum change cannot be negative.'
    else if (f.flowMinRelDev > 10) out.flowMinRelDev = 'The minimum change must be at most 10.'
  }
  if (f.signal) {
    bins('signalBinEvents', f.signalBinEvents, 20)
    positive('signalK', f.signalK, 'the signal-drift threshold')
  }
  if (f.doublet) positive('doubletK', f.doubletK, 'the doublet threshold')
  if (!f.flowRate && !f.signal && !f.margin && !f.doublet) out[''] = 'Turn on at least one check.'
  return out
}

export const firstProblem = (p: Partial<Record<string, string>>): string | null =>
  Object.values(p).find((v): v is string => !!v) ?? null

/** Shorten long names in the middle so their distinguishing ends stay visible. */
export function middleEllipsis(s: string, max: number): string {
  if (s.length <= max || max < 5) return s
  const head = Math.ceil((max - 1) / 2)
  const tail = Math.floor((max - 1) / 2)
  return `${s.slice(0, head)}…${s.slice(s.length - tail)}`
}

/** `BUV395-A · CD3` when the parameter has a marker name, else the detector name. */
export const paramLabel = (p: { name: string; stain?: string | null }): string =>
  p.stain && p.stain !== p.name ? `${p.name} · ${p.stain}` : p.name

const csvCell = (v: string | number): string => {
  const s = plainCell(String(v))
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const REASON_LABEL: Record<string, string> = {
  flow_rate: 'Flow rate',
  signal: 'Signal drift',
  margin: 'Margin events',
  doublet: 'Doublets',
}

/**
 * QC reports as CSV: one block of per-reason counts per sample, then every flagged time bin.
 * Rows are `section,sample,...` so the file filters cleanly in a spreadsheet.
 */
export function qcReportCsv(reports: { sample: string; report: QcReport }[]): string {
  const rows: (string | number)[][] = [
    ['section', 'sample', 'reason', 'events', 'percent', 'start_s', 'end_s', 'bin', 'channel'],
  ]
  for (const { sample, report: r } of reports) {
    const pct = (n: number) => (r.n_events ? ((100 * n) / r.n_events).toFixed(3) : '0')
    rows.push(['summary', sample, 'Total events', r.n_events, '100', '', '', '', ''])
    rows.push([
      'summary',
      sample,
      'Flagged (any reason)',
      r.n_removed,
      pct(r.n_removed),
      '',
      '',
      '',
      '',
    ])
    for (const [key, label] of Object.entries(REASON_LABEL)) {
      const n = (r.by_reason as Record<string, number | undefined>)[key] ?? 0
      rows.push(['summary', sample, label, n, pct(n), '', '', '', ''])
    }
    for (const w of r.warnings) rows.push(['warning', sample, w, '', '', '', '', '', ''])
    for (const b of r.flagged_bins) {
      rows.push([
        'flagged_bin',
        sample,
        REASON_LABEL[b.reason] ?? b.reason,
        b.n_events,
        pct(b.n_events),
        b.start_s.toFixed(3),
        b.end_s.toFixed(3),
        b.bin,
        (b.channels ?? []).join('; '),
      ])
    }
  }
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`
}

/** Helios pulse parameters the Gaussian filter needs (names compared without case or punctuation). */
export const GAUSS_PARAMS = ['Event_length', 'Center', 'Offset', 'Width', 'Residual'] as const

export function missingGaussParams(params: { name: string }[]): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const have = new Set(params.map((p) => norm(p.name)))
  return GAUSS_PARAMS.filter((n) => !have.has(norm(n)))
}

type Problems<T> = Partial<Record<keyof T | '', string>>

export function validateBeadForm(f: BeadForm): Problems<BeadForm> {
  const out: Problems<BeadForm> = {}
  if (!f.channels.split(/[,\s]+/).some(Boolean)) out.channels = 'Name at least one bead channel.'
  if (!Number.isFinite(f.window)) out.window = 'Enter a number of beads.'
  else if (!Number.isInteger(f.window) || f.window < 10)
    out.window = 'Use a whole number of at least 10 beads.'
  return out
}

export function validateDebarcodeForm(f: DebarcodeForm): Problems<DebarcodeForm> {
  const out: Problems<DebarcodeForm> = {}
  if (f.mode === 'choose') {
    if (!Number.isInteger(f.n) || f.n < 2 || f.n > 64) out.n = 'Use 2 to 64 channels.'
    if (!Number.isInteger(f.m) || f.m < 1 || (Number.isInteger(f.n) && f.m >= f.n))
      out.m = 'Use at least 1 and fewer than the number of channels.'
  } else if (!f.csv.trim()) out.csv = 'Paste the barcode key: one barcode per line.'
  if (!Number.isFinite(f.cofactor) || f.cofactor < 0) out.cofactor = 'Use 0 or a positive cofactor.'
  if (!f.autoSep && !(Number.isFinite(f.sep) && f.sep > 0 && f.sep < 1))
    out.sep = 'The separation cutoff must be between 0 and 1.'
  if (!f.autoMahal && !(Number.isFinite(f.mahal) && f.mahal > 0))
    out.mahal = 'The Mahalanobis cutoff must be greater than 0.'
  const firstLine = f.csv.split(/\r?\n/).find((l) => l.trim()) ?? ''
  const cols =
    f.mode === 'choose'
      ? f.n
      : firstLine
          .trim()
          .split(/[,;\t ]+/)
          .filter(Boolean).length
  if (f.channels.length === 0) out.channels = 'Select the barcode channels.'
  else if (Number.isInteger(cols) && cols > 0 && f.channels.length !== cols)
    out.channels = `The key has ${cols} channels but ${f.channels.length} are selected.`
  return out
}

export function validateGaussForm(f: GaussForm): Problems<GaussForm> {
  const out: Problems<GaussForm> = {}
  if (f.auto) {
    if (!(Number.isFinite(f.nMad) && f.nMad > 0)) out.nMad = 'n × MAD must be greater than 0.'
    return out
  }
  let any = false
  for (const [k, [lo, hi]] of Object.entries(f.manual)) {
    if (lo === '' && hi === '') continue
    const a = Number(lo)
    const b = Number(hi)
    if (lo === '' || hi === '' || !Number.isFinite(a) || !Number.isFinite(b)) {
      out.manual = `Give both a minimum and a maximum for ${k.replace('_', ' ')}, or leave both empty.`
      return out
    }
    if (a > b) {
      out.manual = `The minimum for ${k.replace('_', ' ')} is above its maximum.`
      return out
    }
    any = true
  }
  if (!any) out.manual = 'Set at least one pair of bounds.'
  return out
}

/**
 * Likely barcode channels of a CyTOF file, in mass order: palladium channels (102-110Pd, e.g.
 * `Pd102Di`, `102Pd`) or channels whose name or stain says barcode (`BC1`, `Barcode`), as CATALYST
 * picks them.
 */
export function barcodeChannels(
  params: { name: string; stain?: string | null; kind?: string }[],
): string[] {
  const massOf = (t: string): number | null => {
    const m = /(?:^|[^A-Za-z])(?:Pd(1\d\d)|(1\d\d)Pd)/.exec(t) ?? /^Pd(1\d\d)/.exec(t)
    const v = m ? Number(m[1] ?? m[2]) : Number.NaN
    return v >= 102 && v <= 110 ? v : null
  }
  const hits: { name: string; mass: number }[] = []
  for (const p of params) {
    if (p.kind && p.kind !== 'mass') continue
    const mass = massOf(p.name) ?? massOf(p.stain ?? '')
    const named = /\bbarcode|\bBC\d|_BC\d/i.test(`${p.name} ${p.stain ?? ''}`)
    if (mass !== null || named) hits.push({ name: p.name, mass: mass ?? 1000 + hits.length })
  }
  return hits.sort((a, b) => a.mass - b.mass).map((h) => h.name)
}
