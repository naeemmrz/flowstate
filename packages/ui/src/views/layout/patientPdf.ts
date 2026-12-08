import { markerSigned, nameSigns, shortenSigned } from '@flowstate/plot-engine'
import { gatesForSample, type SampleDoc, type WorkspaceDoc } from '@flowstate/state'
import { esc, loadCounts, type RenderEnv, type RenderedPage, sampleCtx } from '../../export'
import { useSteps } from '../../runtime'
import { usePresets } from '../gating/presets'
import { qcFlags } from '../qc/qcLib'

/** What the header block of a per-sample PDF page says. */
export interface PatientHeader {
  sample: string
  file: string
  /** Acquisition date and time from the file's $DATE and $BTIM keywords ('' when absent). */
  acquired: string
  exported: string
  layout: string
  preset: string
  operator: string
  /** `pass`, `review` or '' (QC not run). */
  qc: string
  /** Key populations: count and % of parent. */
  rows: { name: string; count: number; pct: number | null }[]
}

const KEYWORD = (s: SampleDoc, key: string) => {
  const k = Object.keys(s.keywords).find((x) => x.toUpperCase() === key)
  return k ? (s.keywords[k] ?? '').trim() : ''
}

/** "05-MAR-2024 10:20:30" from the FCS date and begin-time keywords. */
export const acquisitionText = (s: SampleDoc): string =>
  [KEYWORD(s, '$DATE'), KEYWORD(s, '$BTIM')].filter(Boolean).join(' ')

/** Header text lines, as drawn (also the PDF subject, so it is searchable). */
export function headerLines(h: PatientHeader): string[] {
  const pair = (k: string, v: string) => (v ? [`${k}: ${v}`] : [])
  return [
    h.sample,
    [
      ...pair('File', h.file),
      ...pair('Acquired', h.acquired || 'not recorded'),
      ...pair('Exported', h.exported),
    ].join('  |  '),
    [
      ...pair('Layout', h.layout),
      ...pair('Preset', h.preset),
      ...pair('Operator', h.operator),
      ...pair('QC', h.qc || 'not run'),
    ].join('  |  '),
  ]
}

/** One-line summary for the PDF's document properties. */
export const headerSubject = (h: PatientHeader): string =>
  [
    h.sample,
    `acquired ${h.acquired || 'not recorded'}`,
    `exported ${h.exported}`,
    ...(h.preset ? [`preset ${h.preset}`] : []),
    `QC ${h.qc || 'not run'}`,
  ].join(' | ')

const fmtCount = (n: number) => n.toLocaleString('en-US')
const fmtPct = (p: number | null) => (p === null ? '' : `${p.toFixed(2)}%`)

const PAD = 12
const MAX_ROWS = 24
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/**
 * A population name in at most `n` characters: stain labels reduced to their markers and signed
 * names shortened keeping every sign, so quadrants never read alike ("Helios− FoxP3+", not
 * "Helios-PE-A− FoxP3-Alex…" twice).
 */
const popLabel = (s: string, n: number) => {
  if (s.length <= n) return s
  const m = markerSigned(s)
  if (m.length <= n) return m
  return nameSigns(m).length > 0 ? shortenSigned(m, (t) => [...t].length <= n, 3) : trunc(m, n)
}

/** Height of the header band for a page of this width. */
export function headerHeight(h: PatientHeader, width: number): number {
  const cols = width >= 700 ? 4 : 3
  const rows = Math.ceil(Math.min(h.rows.length, MAX_ROWS) / cols)
  return PAD + 16 + 2 * 11 + (rows > 0 ? 6 + rows * 10 : 0) + 8
}

/**
 * The page with a header block on top: the page keeps its size, its content is scaled down to
 * make room. The header carries the sample, file, dates, preset, operator, QC flag and a table of
 * the key populations (count, % of parent).
 */
export function withHeader(page: RenderedPage, h: PatientHeader): RenderedPage {
  const m = /^(<svg\b[^>]*>)([\s\S]*)<\/svg>\s*$/.exec(page.svg)
  if (!m) return page
  const { width, height } = page
  const hh = headerHeight(h, width)
  const k = Math.max(0.2, (height - hh) / height)
  const x = (width - width * k) / 2
  const [title, a, b] = headerLines(h)
  const cols = width >= 700 ? 4 : 3
  const shown = h.rows.slice(0, MAX_ROWS)
  const per = Math.ceil(shown.length / cols) || 1
  const cw = Math.min((width - 2 * PAD) / cols, 170)
  const y0 = PAD + 16 + 2 * 11 + 6
  const cells = shown
    .map((r, i) => {
      const cx = PAD + Math.floor(i / per) * cw
      const cy = y0 + (i % per) * 10 + 7
      return (
        `<text x="${cx.toFixed(1)}" y="${cy}" font-size="6.5" fill="#222222">${esc(popLabel(r.name, 24))}</text>` +
        `<text x="${(cx + cw - 10).toFixed(1)}" y="${cy}" font-size="6.5" fill="#222222" text-anchor="end">${esc(`${fmtCount(r.count)}${r.pct === null ? '' : ` (${fmtPct(r.pct)})`}`)}</text>`
      )
    })
    .join('')
  const band =
    `<g data-fs-header="">` +
    `<text x="${PAD}" y="${PAD + 9}" font-size="11" font-weight="bold" fill="#111111">${esc(trunc(title ?? '', 90))}</text>` +
    `<text x="${PAD}" y="${PAD + 20}" font-size="7" fill="#333333">${esc(a ?? '')}</text>` +
    `<text x="${PAD}" y="${PAD + 31}" font-size="7" fill="#333333">${esc(b ?? '')}</text>` +
    cells +
    `<line x1="${PAD}" y1="${hh - 4}" x2="${width - PAD}" y2="${hh - 4}" stroke="#999999" stroke-width="0.5"/>` +
    `</g>`
  const svg = `${m[1]}<rect width="${width}" height="${height}" fill="#ffffff"/>${band}<g transform="translate(${x.toFixed(2)} ${hh}) scale(${k.toFixed(5)})">${m[2]}</g></svg>`
  return { ...page, svg }
}

/** Header of a sample from what the document knows; `counts` are the events per population id. */
export function patientHeader(
  doc: WorkspaceDoc,
  sampleId: string,
  o: {
    counts: { total: number; counts: Record<string, number> } | null
    layout: string
    preset: string
    operator: string
    qc: string
    today?: Date
  },
): PatientHeader {
  const s = doc.samples[sampleId] as SampleDoc
  const gates = gatesForSample(doc, sampleId)
  const byId = new Map(gates.map((g) => [g.id, g]))
  const count = (id: string | null) =>
    id === null ? (o.counts?.total ?? null) : (o.counts?.counts[id] ?? null)
  const rows = o.counts
    ? gates.map((g) => {
        const n = count(g.id) ?? 0
        const parent = g.parent && byId.has(g.parent) ? count(g.parent) : count(null)
        return { name: g.name, count: n, pct: parent ? (100 * n) / parent : null }
      })
    : []
  return {
    sample: s.name,
    // the sample's own name: $FIL is what the instrument wrote, often shared by several files
    // ("LINEA2.fcs" for four donors); it follows when it says something else
    file: (() => {
      const fil = KEYWORD(s, '$FIL')
      const own = /\.fcs$/i.test(s.name) ? s.name : `${s.name}.fcs`
      return fil && fil !== own && fil !== s.name ? `${own} ($FIL ${fil})` : own
    })(),
    acquired: acquisitionText(s),
    exported: (o.today ?? new Date()).toISOString().slice(0, 10),
    layout: o.layout,
    preset: o.preset,
    operator: o.operator || KEYWORD(s, '$OP'),
    qc: o.qc,
    rows,
  }
}

/** Header for a sample while exporting: counts from the engine, preset applied last, QC flag. */
export async function loadPatientHeader(
  env: RenderEnv,
  sampleId: string,
  layout: string,
  operator: string,
): Promise<PatientHeader> {
  const ctx = sampleCtx(env, sampleId)
  const counts = ctx ? await loadCounts(env, ctx).catch(() => null) : null
  const { presets, lastId } = usePresets.getState()
  return patientHeader(env.doc, sampleId, {
    counts,
    layout,
    preset: presets.find((p) => p.id === lastId)?.name ?? '',
    operator,
    qc: qcFlags(env.doc, useSteps.getState().results, [sampleId])[sampleId] ?? '',
  })
}

/**
 * The page with its sample named in a small grey line at its foot (in the bottom margin), for
 * files that hold pages of many samples when the page itself does not say which sample it shows.
 */
export function withSampleFooter(page: RenderedPage, sample: string): RenderedPage {
  const m = /^([\s\S]*)<\/svg>\s*$/.exec(page.svg)
  if (!m) return page
  const y = page.height - Math.min(10, page.height * 0.02)
  const foot = `<text x="${PAD}" y="${y.toFixed(1)}" font-size="7" fill="#666666" data-fs-footer="">${esc(`Sample: ${sample}`)}</text>`
  return { ...page, svg: `${m[1]}${foot}</svg>` }
}
