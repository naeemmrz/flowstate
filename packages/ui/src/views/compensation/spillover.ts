import type { CompSpec, ParamInfo } from '@flowstate/schemas'
import { stainMarker } from '../gating/lib'

/** How the numbers of a pasted/imported matrix are written: percent (diagonal 100) or fraction (diagonal 1). */
export type Units = 'percent' | 'fraction'

export type ParseResult =
  | {
      ok: true
      spec: CompSpec
      /** Units the values were read in. */
      units: Units
      /** Units the heuristic (or a `# ... percent` comment) suggests. */
      guessed: Units
      /** No detector names in the text: `spec.detectors` came from `opts.detectors`. */
      headerless: boolean
      /** Names in the text that were stain names ($PnS), read as these detectors. */
      renamed: [string, string][]
      /** Time or scatter rows and columns (nothing spills into or out of them) that were left out. */
      dropped: string[]
    }
  | { ok: false; error: string }

const clean = (s: string) =>
  s
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim()
/** Tab, then semicolon (decimal-comma CSV), then comma, then runs of spaces; trailing empty cells dropped. */
const splitRow = (line: string): string[] => {
  const t = line.includes('\t') ? '\t' : line.includes(';') ? ';' : line.includes(',') ? ',' : null
  const cells = (t ? line.split(t) : line.trim().split(/\s+/)).map(clean)
  while (cells.length > 1 && cells[cells.length - 1] === '') cells.pop()
  return cells
}

const NUM = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)(e[+-]?\d+)?$/i
/** A number as people type it: "0,5" is 0.5, a trailing % is ignored. Letters are not numbers. */
export function parseNumber(s: string): number | null {
  const t = s.trim().replace(/\s*%$/, '')
  if (!NUM.test(t)) return null
  const n = Number(t.replace(',', '.'))
  return Number.isFinite(n) ? n : null
}
const isNum = (s: string) => parseNumber(s) !== null

/** Percent when the diagonal is ~100 or any value is clearly above 1; fraction otherwise. */
export function guessUnits(values: number[], n: number): Units {
  const diag = Array.from({ length: n }, (_, i) => values[i * n + i] ?? 0)
  if (diag.every((d) => Math.abs(d - 1) < 1e-6)) return 'fraction'
  if (diag.every((d) => Math.abs(d - 100) < 1e-6)) return 'percent'
  return values.some((v) => Math.abs(v) > 2) ? 'percent' : 'fraction'
}

interface RawMatrix {
  detectors: string[] | null
  values: number[]
  declared: Units | null
}

const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*"([^"]*)"`).exec(attrs)
  return m ? (m[1] as string) : null
}

/** FlowJo .mtx (`<spillover>` rows of `<coefficient parameter= value=>`) or Gating-ML `spectrumMatrix`. */
function parseXml(text: string): RawMatrix | string {
  const rows = [
    ...text.matchAll(/<(?:[\w.-]+:)?spillover\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?spillover>/g),
  ]
  const coef = (body: string) =>
    [...body.matchAll(/<(?:[\w.-]+:)?coefficient\b([^>]*?)\/?>/g)].map((m) => m[1] as string)
  if (rows.length > 0) {
    const detectors = rows.map((r) => attr(r[1] as string, 'parameter') ?? '')
    if (detectors.some((d) => !d)) return 'A <spillover> row has no parameter name'
    const n = detectors.length
    const values = new Array<number>(n * n).fill(0)
    for (const [i, r] of rows.entries()) {
      for (const a of coef(r[2] as string)) {
        const p = attr(a, 'parameter')
        const v = parseNumber(attr(a, 'value') ?? '')
        const j = p ? detectors.indexOf(p) : -1
        if (j < 0)
          return `Coefficient for "${p ?? '?'}" in row ${detectors[i]} is not a matrix detector`
        if (v === null) return `Coefficient ${detectors[i]} → ${p} is not a number`
        values[i * n + j] = v
      }
    }
    return { detectors, values, declared: null }
  }
  const spec = /<(?:[\w.-]+:)?spectrumMatrix\b[\s\S]*?<\/(?:[\w.-]+:)?spectrumMatrix>/.exec(text)
  if (spec) {
    const block = (tag: string) =>
      new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`).exec(
        spec[0],
      )?.[1] ?? ''
    const names = (b: string) =>
      [...b.matchAll(/<(?:[\w.-]+:)?fcs-dimension\b([^>]*?)\/?>/g)].map(
        (m) => attr(m[1] as string, 'name') ?? '',
      )
    const detectors = names(block('detectors'))
    const spectra = [
      ...spec[0].matchAll(/<(?:[\w.-]+:)?spectrum\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?spectrum>/g),
    ]
    const n = detectors.length
    if (n === 0 || spectra.length !== n)
      return `spectrumMatrix has ${spectra.length} spectra for ${n} detectors; only square matrices can be used`
    const values: number[] = []
    for (const s of spectra) {
      const vs = coef(s[1] as string).map((a) => parseNumber(attr(a, 'value') ?? ''))
      if (vs.length !== n || vs.some((v) => v === null))
        return 'A spectrum row has the wrong number of coefficients'
      values.push(...(vs as number[]))
    }
    return { detectors, values, declared: null }
  }
  return 'This XML has no spillover values (expected FlowJo .mtx <spillover>/<coefficient> elements or a Gating-ML spectrumMatrix)'
}

function parseTable(text: string): RawMatrix | string {
  const all = text.replace(/^﻿/, '').split(/\r?\n/)
  const comments = all.filter((l) => l.trim().startsWith('#')).join(' ')
  const declared: Units | null = /\bpercent\b/i.test(comments)
    ? 'percent'
    : /\bfraction/i.test(comments)
      ? 'fraction'
      : null
  let lines = all.map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  // A header row written as a comment ("# FITC-A,PE-A,…", as FlowKit and numpy.savetxt write it):
  // the last comment line just above the values, when it names one detector per column and is
  // not prose (FlowState's own "# … values in percent …" line has words, not a list).
  const firstData = all.findIndex((l) => l.trim() !== '' && !l.trim().startsWith('#'))
  const above = firstData > 0 ? (all[firstData - 1] ?? '').trim() : ''
  const top = lines[0]
  const sep = top ? ['\t', ';', ','].find((d) => top.includes(d)) : undefined
  if (top && sep && above.startsWith('#')) {
    const names = above.replace(/^#\s*/, '').split(sep).map(clean)
    const cells = splitRow(top)
    if (
      names.length > 1 &&
      names.length === cells.length &&
      names.every(
        (s) =>
          s !== '' &&
          !isNum(s) &&
          !/[=;()]/.test(s) &&
          !/\b(values?|rows?|columns?|percent|fractions?|matrix|units?)\b/i.test(s),
      ) &&
      cells.every((c) => isNum(c))
    )
      lines = [names.join(sep), ...lines]
  }
  // FlowJo 9 text .mtx starts with name/prefix/suffix lines that lack the table's delimiter.
  const last = lines[lines.length - 1] ?? ''
  const delim = ['\t', ';', ','].find((d) => last.includes(d))
  if (delim)
    while (lines.length > 1 && !(lines[0] as string).includes(delim)) lines = lines.slice(1)
  const rows = lines.map(splitRow)
  if (rows.length === 0) return 'Nothing to read: paste a matrix with one row per detector'
  const first = rows[0] as string[]
  const hasHeader =
    first.slice(1).some((c) => !isNum(c)) || (first.length === 1 && !isNum(first[0] ?? ''))
  const body = hasHeader ? rows.slice(1) : rows
  const n = body.length
  if (n === 0) return 'Found a header row but no rows of values'
  const labelled = body.some((r) => !isNum(r[0] ?? ''))
  const values: number[] = []
  const labels: string[] = []
  for (const [r, row] of body.entries()) {
    const label = labelled ? (row[0] ?? '') : ''
    const cells = labelled ? row.slice(1) : row
    const where = `Row ${r + 1}${label ? ` (${label})` : ''}`
    if (cells.length !== n)
      return `${where} has ${cells.length} value${cells.length === 1 ? '' : 's'}, but a matrix with ${n} rows needs ${n} per row`
    for (const [c, cell] of cells.entries()) {
      const v = parseNumber(cell)
      if (v === null) return `${where}, column ${c + 1}: "${cell}" is not a number`
      values.push(v)
    }
    labels.push(label)
  }
  let detectors: string[] | null = null
  if (hasHeader) {
    let h = first
    // A corner cell above the row labels (any text), or an empty / generic one without them.
    const corner = h[0] ?? ''
    if (
      h.length === n + 1 &&
      (labelled ||
        corner === '' ||
        /^(source|detector|spill\w*|matrix|name|channel|fluor\w*|param\w*|comp\w*)$/i.test(corner))
    )
      h = h.slice(1)
    if (h.length !== n)
      return `The header names ${h.length} detectors but there ${n === 1 ? 'is 1 row' : `are ${n} rows`} of values`
    detectors = h
    // Rows labelled in another order than the header are put back in header order.
    if (
      labelled &&
      labels.join('\u0000') !== h.join('\u0000') &&
      new Set(labels).size === n &&
      labels.every((l) => h.includes(l))
    ) {
      const out = new Array<number>(n * n)
      for (const [r, l] of labels.entries()) {
        const to = h.indexOf(l)
        for (let c = 0; c < n; c++) out[to * n + c] = values[r * n + c] as number
      }
      values.splice(0, values.length, ...out)
    }
  } else if (labelled) detectors = labels
  return { detectors, values, declared }
}

/**
 * Parse a spillover matrix from CSV/TSV/whitespace text, FlowJo .mtx (text or XML) or Gating-ML.
 * A header of detector names (with or without a corner cell), row labels, or neither (a bare square
 * block, mapped to `opts.detectors`). Values are read in `opts.units`, else the guessed units.
 */
export function parseMatrixText(
  text: string,
  opts: {
    units?: Units | undefined
    detectors?: string[] | undefined
    /** The samples' parameters: stain names in the text are read as their detectors. */
    params?: ParamInfo[] | undefined
  } = {},
): ParseResult {
  const raw = /<\?xml|<(?:[\w.-]+:)?(spillover|spectrumMatrix|gatingML)\b/i.test(text)
    ? parseXml(text)
    : parseTable(text)
  if (typeof raw === 'string') return { ok: false, error: raw }
  const n = Math.round(Math.sqrt(raw.values.length))
  let headerless = false
  let detectors = raw.detectors
  if (!detectors) {
    const d = opts.detectors ?? []
    if (d.length === 0)
      return { ok: false, error: `A ${n}×${n} block without detector names: add a header row` }
    if (d.length !== n)
      return {
        ok: false,
        error: `A ${n}×${n} block without detector names, but the samples have ${d.length} fluorescence detectors; add a header row of detector names`,
      }
    detectors = d
    headerless = true
  }
  if (new Set(detectors).size !== n) {
    const dup = detectors.find((d, i) => detectors.indexOf(d) !== i)
    return { ok: false, error: `Detector "${dup}" is named twice; detector names must be unique` }
  }
  const guessed = raw.declared ?? guessUnits(raw.values, n)
  const units = opts.units ?? guessed
  const values = units === 'percent' ? raw.values.map((v) => v / 100) : raw.values
  const fit = opts.params
    ? toDetectors({ detectors, values }, opts.params)
    : { spec: { detectors, values }, renamed: [], dropped: [] }
  return { ok: true, ...fit, units, guessed, headerless }
}

const norm = (s: string) => s.trim().toLowerCase()
const noArea = (s: string) => s.replace(/[-_ ]?a$/i, '')

/** The one parameter a name in a pasted matrix means: the detector itself, its stain ($PnS),
 *  either without the area suffix, or the marker of the stain. Null when none or several do. */
function paramFor(name: string, params: ParamInfo[]): ParamInfo | null {
  const exact = params.find((p) => p.name === name)
  if (exact) return exact
  const n = norm(name)
  const tests: ((p: ParamInfo) => boolean)[] = [
    (p) => norm(p.name) === n,
    (p) => !!p.stain && norm(p.stain) === n,
    (p) => norm(noArea(p.name)) === norm(noArea(name)),
    (p) => !!p.stain && norm(noArea(p.stain)) === norm(noArea(name)),
    (p) => !!p.stain && norm(stainMarker(p.stain)) === norm(stainMarker(name)),
  ]
  for (const t of tests) {
    const hit = params.filter(t)
    if (hit.length === 1) return hit[0] as ParamInfo
    if (hit.length > 1) return null
  }
  return null
}

/**
 * A pasted matrix in the samples' terms: names that are stain names (as spreadsheets often carry
 * them) become their detectors, and Time or scatter rows that take part in no spillover are left
 * out. Anything ambiguous stays as it was, so the usual "no matching detectors" check still speaks.
 */
export function toDetectors(
  spec: CompSpec,
  params: ParamInfo[],
): { spec: CompSpec; renamed: [string, string][]; dropped: string[] } {
  const n = spec.detectors.length
  const found = spec.detectors.map((d) => paramFor(d, params))
  const names = found.map((p, i) => p?.name ?? (spec.detectors[i] as string))
  const unique = new Set(names).size === n
  const detectors = unique ? names : spec.detectors
  const renamed: [string, string][] = unique
    ? spec.detectors.flatMap((d, i) =>
        d !== names[i] ? [[d, names[i] as string] as [string, string]] : [],
      )
    : []
  const inert = (i: number) => {
    for (let j = 0; j < n; j++)
      if (j !== i && (spec.values[i * n + j] !== 0 || spec.values[j * n + i] !== 0)) return false
    return true
  }
  const drop = found.map(
    (p, i) => unique && !!p && (p.kind === 'time' || p.kind === 'scatter') && inert(i),
  )
  if (!drop.some(Boolean) || drop.every(Boolean))
    return { spec: { detectors, values: spec.values }, renamed, dropped: [] }
  const keep = detectors.map((_, i) => i).filter((i) => !drop[i])
  const values: number[] = []
  for (const r of keep) for (const c of keep) values.push(spec.values[r * n + c] as number)
  return {
    spec: { detectors: keep.map((i) => detectors[i] as string), values },
    renamed: renamed.filter(([, to]) => keep.some((i) => detectors[i] === to)),
    dropped: detectors.filter((_, i) => drop[i]),
  }
}

/** CSV in the units the editor shows (percent), with a comment saying so; `parseMatrixText` reads it back. */
export function serializeMatrixCsv(spec: CompSpec): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const n = spec.detectors.length
  const rows = [
    '# FlowState spillover matrix; values in percent (diagonal = 100); rows = fluorochrome, columns = detector',
    ['', ...spec.detectors].map(q).join(','),
  ]
  for (let i = 0; i < n; i++) {
    rows.push(
      [
        q(spec.detectors[i] ?? ''),
        ...spec.values
          .slice(i * n, (i + 1) * n)
          .map((v) => String(Number((v * 100).toPrecision(12)))),
      ].join(','),
    )
  }
  return `${rows.join('\n')}\n`
}

export function identity(detectors: string[]): CompSpec {
  const n = detectors.length
  return { detectors, values: Array.from({ length: n * n }, (_, k) => (k % (n + 1) === 0 ? 1 : 0)) }
}

/** Every off-diagonal value is 0: applying the matrix changes nothing. */
export function isIdentity(spec: CompSpec): boolean {
  const n = spec.detectors.length
  return n > 0 && spec.values.every((v, k) => k % (n + 1) === 0 || v === 0)
}

const SPILL_KEYS = ['$SPILLOVER', '$SPILL', 'SPILL', 'SPILLOVER']

/**
 * The spillover matrix stored in a file's keywords, read the way the engine reads it at import:
 * `$SPILLOVER` (or `$SPILL`, `SPILL`, `SPILLOVER`) as `n, detectors…, n×n values`, else FCS 3.0
 * `$COMP` (`n, n×n values`) over the first n parameters. Null when there is none or it is malformed.
 */
export function spilloverFromKeywords(
  keywords: Record<string, string>,
  paramNames: string[],
): CompSpec | null {
  const nums = (parts: string[]): number[] | null => {
    const out = parts.map((p) => (NUM.test(p) ? Number(p) : Number.NaN))
    return out.every((v) => Number.isFinite(v)) ? out : null
  }
  for (const key of SPILL_KEYS) {
    const raw = keywords[key]
    if (raw === undefined) continue
    const parts = raw.split(',').map((p) => p.trim())
    const n = Number(parts[0])
    if (!Number.isInteger(n) || n <= 0 || parts.length !== 1 + n + n * n) return null
    const values = nums(parts.slice(n + 1))
    return values ? { detectors: parts.slice(1, n + 1), values } : null
  }
  const comp = keywords.$COMP
  if (comp === undefined) return null
  const parts = comp.split(',').map((p) => p.trim())
  const n = Number(parts[0])
  if (!Number.isInteger(n) || n <= 0 || parts.length !== 1 + n * n || paramNames.length < n)
    return null
  const values = nums(parts.slice(1))
  return values ? { detectors: paramNames.slice(0, n), values } : null
}

export const cellIndex = (n: number, row: number, col: number) => row * n + col

export function setCell(spec: CompSpec, row: number, col: number, value: number): CompSpec {
  const n = spec.detectors.length
  const values = spec.values.slice()
  values[cellIndex(n, row, col)] = value
  return { ...spec, values }
}

export interface Validation {
  ok: boolean
  error: string | null
  /** Rough conditioning: ratio of largest to smallest pivot magnitude. Large = unstable compensation. */
  pivotRatio: number
}

/** Gaussian elimination with partial pivoting; a (near-)zero pivot means the matrix is singular. */
export function validateSpillover(spec: CompSpec): Validation {
  const n = spec.detectors.length
  if (spec.values.length !== n * n)
    return { ok: false, error: 'Matrix is not square', pivotRatio: Infinity }
  if (spec.values.some((v) => !Number.isFinite(v)))
    return { ok: false, error: 'Matrix contains a non-numeric value', pivotRatio: Infinity }
  const a = Array.from({ length: n }, (_, i) => spec.values.slice(i * n, (i + 1) * n))
  let min = Infinity
  let max = 0
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]?.[c] ?? 0) > Math.abs(a[p]?.[c] ?? 0)) p = r
    const pivot = Math.abs(a[p]?.[c] ?? 0)
    if (pivot < 1e-9)
      return { ok: false, error: 'Matrix is singular and cannot be inverted', pivotRatio: Infinity }
    min = Math.min(min, pivot)
    max = Math.max(max, pivot)
    const rowP = a[p] as number[]
    a[p] = a[c] as number[]
    a[c] = rowP
    for (let r = c + 1; r < n; r++) {
      const row = a[r] as number[]
      const f = (row[c] as number) / (rowP[c] as number)
      for (let k = c; k < n; k++) row[k] = (row[k] as number) - f * (rowP[k] as number)
    }
  }
  return { ok: true, error: null, pivotRatio: n === 0 ? 1 : max / min }
}

export interface CellDiff {
  row: number
  col: number
  from: number
  to: number
}

/** Cells that differ from a reference matrix, matched by detector name (so reordering is not a diff). */
export function diffMatrices(current: CompSpec, reference: CompSpec): CellDiff[] {
  const n = current.detectors.length
  const m = reference.detectors.length
  const out: CellDiff[] = []
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const rr = reference.detectors.indexOf(current.detectors[r] as string)
      const rc = reference.detectors.indexOf(current.detectors[c] as string)
      if (rr < 0 || rc < 0) continue
      const from = reference.values[rr * m + rc] as number
      const to = current.values[r * n + c] as number
      if (Math.abs(from - to) > 1e-9) out.push({ row: r, col: c, from, to })
    }
  }
  return out
}

/** Heat levels by |spillover| (fraction): from this size up, this much of the colour over the card. */
const HEAT: [number, number][] = [
  [0.12, 52],
  [0.04, 42],
  [0.01, 32],
  [1e-3, 22],
]

/**
 * CSS colour for a cell: accent for positive spillover, warning for negative, in four steps (each
 * at least 1.25:1 from the last, the first 1.5:1 from the card on both themes; the cell text keeps
 * 4.5:1 on every step).
 */
export function heatBackground(value: number, isDiagonal: boolean): string {
  if (isDiagonal) return 'var(--fs-bg-sunken)'
  const mag = Math.abs(value)
  const level = HEAT.find(([min]) => mag >= min)
  if (!level) return 'transparent'
  const base = value >= 0 ? 'var(--fs-accent)' : 'var(--fs-warning)'
  return `color-mix(in srgb, ${base} ${level[1]}%, var(--fs-bg-elev))`
}

export const fmtPercent = (v: number) => (Math.round(v * 1e4) / 100).toString()

/** Spillover below 0.1 % either way: measurement noise, shown faded and never flagged. */
export const NOISE = 1e-3
export const isNoise = (fraction: number) => fraction !== 0 && Math.abs(fraction) < NOISE
/** A cell as shown: percent rounded to 3 decimals (no "-0"). */
export const fmtCell = (v: number) => {
  const r = Math.round(v * 1e5) / 1000
  return (r === 0 ? 0 : r).toString()
}
/** The stored value in full, for the cell's tooltip. */
export const fullPercent = (v: number) => `${Number((v * 100).toPrecision(10))} %`

export interface ControlMatch {
  sampleId: string
  sampleName: string
  detector: string | null
}

const tokens = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
export const isUnstainedName = (name: string) =>
  /unstain|blank|negative|\bneg\b|\bctrl\b|control only/i.test(name)

/** Guess which detector a single-stain control stains by matching its name to $PnS / $PnN (longest match wins). */
export function matchControl(sampleName: string, params: ParamInfo[]): string | null {
  // an FMO (fluorescence minus one) control lacks a stain: it is not a single-stain control
  if (/(^|[^a-z])fmo([^a-z]|$)/i.test(sampleName)) return null
  const toks = new Set(tokens(sampleName))
  const lower = sampleName.toLowerCase()
  let best: { name: string; len: number } | null = null
  for (const p of params) {
    if (p.kind !== 'fluor' && p.kind !== 'mass') continue
    for (const cand of [p.stain, p.name]) {
      if (!cand) continue
      const c = cand.toLowerCase().replace(/-a$|-h$/, '')
      const hit =
        c.length >= 2 &&
        (toks.has(c) || tokens(c).some((t) => t.length >= 3 && toks.has(t)) || lower.includes(c))
      if (hit && (!best || c.length > best.len)) best = { name: p.name, len: c.length }
    }
    // the marker of an Attune-style stain ("LD-Fixable Near IR-A" → "LD"): a whole word only
    const m = p.stain ? stainMarker(p.stain).toLowerCase() : ''
    if (m.length >= 2 && toks.has(m) && (!best || m.length > best.len))
      best = { name: p.name, len: m.length }
  }
  return best?.name ?? null
}

/** A control's set: its name without the last word ("…_Compensation_BL1-A" → "…_Compensation"). */
const setOf = (name: string) => name.replace(/\.fcs$/i, '').replace(/[_\s][^_\s]*$/, '')

/**
 * Unstained and single-stain controls among `samples`, guessed from their names. When two sets
 * of controls cover the same detectors (bead compensation controls and single-stained cells, say),
 * one control per detector is kept: from the compensation set ("comp" in the name), else from the
 * set covering most detectors. The unstained is the one of that set; a set without one (beads
 * carry their own negatives) uses each control's own negative events.
 */
export function matchControls(samples: { id: string; name: string; params: ParamInfo[] }[]): {
  unstained: string | null
  controls: ControlMatch[]
} {
  const unstainedAll = samples.filter((s) => isUnstainedName(s.name))
  const matched = samples
    .filter((s) => !unstainedAll.includes(s))
    .map((s) => ({ sampleId: s.id, sampleName: s.name, detector: matchControl(s.name, s.params) }))
  const byDet = new Map<string, ControlMatch[]>()
  for (const c of matched)
    if (c.detector) byDet.set(c.detector, [...(byDet.get(c.detector) ?? []), c])
  const dup = [...byDet.values()].some((cs) => cs.length > 1)
  let chosenSet: string | null = null
  if (dup) {
    const sizes = new Map<string, number>()
    for (const c of matched)
      if (c.detector) sizes.set(setOf(c.sampleName), (sizes.get(setOf(c.sampleName)) ?? 0) + 1)
    const score = (set: string) => (/comp/i.test(set) ? 1e6 : 0) + (sizes.get(set) ?? 0)
    chosenSet = [...sizes.keys()].sort((a, b) => score(b) - score(a))[0] ?? null
    for (const cs of byDet.values()) {
      if (cs.length < 2) continue
      const keep = cs.find((c) => setOf(c.sampleName) === chosenSet) ?? cs[0]
      for (const c of cs) if (c !== keep) c.detector = null
    }
  }
  const sets = new Set(matched.filter((c) => c.detector).map((c) => setOf(c.sampleName)))
  const unstained =
    unstainedAll.length === 0
      ? null
      : sets.size === 0
        ? (unstainedAll[0]?.id ?? null)
        : (unstainedAll.find((u) => sets.has(setOf(u.name)))?.id ??
          // one set and an unstained beside it with no common set name: the classic folder of
          // "Unstained.fcs", "FITC.fcs", … (no shared prefix at all)
          (dup ? null : (unstainedAll[0]?.id ?? null)))
  return {
    unstained,
    controls: [
      ...matched,
      ...unstainedAll
        .filter((u) => u.id !== unstained)
        .map((u) => ({ sampleId: u.id, sampleName: u.name, detector: null })),
    ],
  }
}

/** A matrix can only be applied to a sample that has every detector it names. */
export function canApply(spec: CompSpec, params: { name: string }[]): boolean {
  const names = new Set(params.map((p) => p.name))
  return spec.detectors.every((d) => names.has(d))
}

/** Default detectors for a blank matrix: colour channels, else everything that is not scatter/time. */
export function detectorNames(params: ParamInfo[]): string[] {
  const colour = params.filter((p) => p.kind === 'fluor' || p.kind === 'mass')
  return (
    colour.length > 0 ? colour : params.filter((p) => p.kind !== 'scatter' && p.kind !== 'time')
  ).map((p) => p.name)
}

/** A typed matrix cell (in percent): the value as a fraction, or why it cannot be used. */
export function parseCellInput(
  text: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (text.trim() === '') return { ok: false, error: 'Enter a number' }
  const v = parseNumber(text)
  if (v === null) return { ok: false, error: `"${text.trim()}" is not a number` }
  return { ok: true, value: v / 100 }
}

/** Spillover outside 0–100 % is possible (negative after unmixing, >100 for dim primaries) but usually a typo. */
export const isUnusual = (fraction: number) => fraction < -NOISE || fraction > 1

/**
 * The editable cell reached from (row, col) by an arrow key, over the shown detectors,
 * skipping the diagonal; null at the edge.
 */
export function moveCell(
  shown: number[],
  row: number,
  col: number,
  key: string,
): { row: number; col: number } | null {
  const step = {
    ArrowUp: [-1, 0],
    ArrowDown: [1, 0],
    ArrowLeft: [0, -1],
    ArrowRight: [0, 1],
  }[key] as [number, number] | undefined
  if (!step) return null
  let ri = shown.indexOf(row)
  let ci = shown.indexOf(col)
  if (ri < 0 || ci < 0) return null
  for (;;) {
    ri += step[0]
    ci += step[1]
    const r = shown[ri]
    const c = shown[ci]
    if (r === undefined || c === undefined) return null
    if (r !== c) return { row: r, col: c }
  }
}

/** Why a matrix must not be applied to data (null when it can be): the engine would refuse to invert it. */
export function applyBlockReason(spec: CompSpec, engineError?: string | null): string | null {
  const v = validateSpillover(spec)
  if (!v.ok) return `${v.error}; fix it before applying`
  if (engineError) return `The engine cannot use this matrix: ${engineError}`
  return null
}

/** Fluorescence detectors of the samples that a matrix does not cover (they stay uncompensated). */
export function uncoveredDetectors(spec: CompSpec, params: ParamInfo[]): string[] {
  const have = new Set(spec.detectors)
  // Acquisition matrices usually list Area channels only; Height/Width channels are then not expected.
  const kind = (d: string) => /-(A|H|W)$/.exec(d)?.[1] ?? ''
  const kinds = new Set(spec.detectors.map(kind))
  return detectorNames(params).filter((d) => !have.has(d) && kinds.has(kind(d)))
}

/** A computed matrix with its detectors in the samples' acquisition (parameter) order. */
export function inParamOrder(spec: CompSpec, order: string[]): CompSpec {
  const rank = (d: string) => {
    const i = order.indexOf(d)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  const n = spec.detectors.length
  const perm = spec.detectors
    .map((_, i) => i)
    .sort((a, b) => {
      const da = spec.detectors[a] as string
      const db = spec.detectors[b] as string
      return rank(da) - rank(db) || a - b
    })
  return {
    detectors: perm.map((i) => spec.detectors[i] as string),
    values: perm.flatMap((r) => perm.map((c) => spec.values[r * n + c] ?? 0)),
  }
}

/**
 * The spillover matrix the instrument wrote into most of the samples (identity matrices, as bead
 * controls often carry, do not count). Null when no sample has one.
 */
export function instrumentMatrix(samples: { spillover: CompSpec | null }[]): CompSpec | null {
  const n = new Map<string, { spec: CompSpec; k: number }>()
  for (const s of samples) {
    if (!s.spillover || isIdentity(s.spillover)) continue
    const key = JSON.stringify(s.spillover)
    const e = n.get(key)
    if (e) e.k++
    else n.set(key, { spec: s.spillover, k: 1 })
  }
  let best: { spec: CompSpec; k: number } | null = null
  for (const e of n.values()) if (!best || e.k > best.k) best = e
  return best?.spec ?? null
}

/**
 * Where row `detector` of a computed matrix differs most from the instrument's matrix (fractions),
 * when that is more than `limit` (0.03 = 3 percentage points). Off-diagonal cells only.
 */
export function rowDeparture(
  spec: CompSpec,
  ref: CompSpec,
  detector: string,
  limit = 0.03,
): { to: string; got: number; ref: number } | null {
  const r = spec.detectors.indexOf(detector)
  const rr = ref.detectors.indexOf(detector)
  if (r < 0 || rr < 0) return null
  const n = spec.detectors.length
  const m = ref.detectors.length
  let worst: { to: string; got: number; ref: number } | null = null
  for (const [c, to] of spec.detectors.entries()) {
    const rc = ref.detectors.indexOf(to)
    if (c === r || rc < 0 || rc === rr) continue
    const got = spec.values[r * n + c] ?? 0
    const want = ref.values[rr * m + rc] ?? 0
    if (
      Math.abs(got - want) > limit &&
      (!worst || Math.abs(got - want) > Math.abs(worst.got - worst.ref))
    )
      worst = { to, got, ref: want }
  }
  return worst
}
