import type { CompSpec, ParamInfo } from '@flowstate/schemas'

export type ParseResult = { ok: true; spec: CompSpec } | { ok: false; error: string }

const clean = (s: string) =>
  s
    .trim()
    .replace(/^["']|["']$/g, '')
    .trim()
const splitRow = (line: string): string[] => {
  const t = line.includes('\t') ? '\t' : line.includes(',') ? ',' : line.includes(';') ? ';' : null
  return (t ? line.split(t) : line.trim().split(/\s+/)).map(clean)
}
const isNum = (s: string) => s !== '' && Number.isFinite(Number(s.replace('%', '')))
const num = (s: string) => Number(s.replace('%', ''))

/**
 * Parse a spillover matrix from CSV/TSV/whitespace text (also FlowJo `.mtx` paste).
 * Header row = detector names (an extra leading cell is allowed), then N rows of N numbers,
 * optionally preceded by a row label. Matrices written in percent (diagonal ~100) are scaled to 1.
 */
export function parseMatrixText(text: string): ParseResult {
  const lines = text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !/^<\/?matrix/i.test(l))
  if (lines.length < 2)
    return { ok: false, error: 'Need a header row of detector names and one row per detector' }
  let header = splitRow(lines[0] as string)
  const body = lines.slice(1).map(splitRow)
  const n = body.length
  const widths = new Set(body.map((r) => r.length))
  if (widths.size !== 1) return { ok: false, error: 'Rows have different numbers of columns' }
  const w = body[0]?.length ?? 0
  const labelled = w === n + 1
  if (!labelled && w !== n)
    return { ok: false, error: `Expected ${n} or ${n + 1} columns per row, found ${w}` }
  if (header.length === n + 1) {
    const corner = header[0] ?? ''
    if (
      corner !== '' &&
      !/^(source|detector|spillover|matrix|name|channel|fluorochrome|parameter|comp\w*)$|[\\/]/i.test(
        corner,
      )
    )
      return {
        ok: false,
        error: `Header has ${header.length} detector names but there are ${n} rows`,
      }
    header = header.slice(1)
  }
  if (header.length !== n)
    return {
      ok: false,
      error: `Header has ${header.length} detector names but there are ${n} rows`,
    }
  if (new Set(header).size !== n) return { ok: false, error: 'Detector names must be unique' }
  const values: number[] = []
  for (const [r, row] of body.entries()) {
    for (const [c, cell] of (labelled ? row.slice(1) : row).entries()) {
      if (!isNum(cell))
        return { ok: false, error: `Row ${r + 1}, column ${c + 1}: "${cell}" is not a number` }
      values.push(num(cell))
    }
  }
  const diag = Array.from({ length: n }, (_, i) => values[i * n + i] as number)
  if (diag.every((d) => Math.abs(d - 100) < 1e-6))
    for (let i = 0; i < values.length; i++) values[i] = (values[i] as number) / 100
  return { ok: true, spec: { detectors: header, values } }
}

export function serializeMatrixCsv(spec: CompSpec): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  const n = spec.detectors.length
  const rows = [['', ...spec.detectors].map(q).join(',')]
  for (let i = 0; i < n; i++) {
    rows.push(
      [
        q(spec.detectors[i] ?? ''),
        ...spec.values.slice(i * n, (i + 1) * n).map((v) => String(v)),
      ].join(','),
    )
  }
  return `${rows.join('\n')}\n`
}

export function identity(detectors: string[]): CompSpec {
  const n = detectors.length
  return { detectors, values: Array.from({ length: n * n }, (_, k) => (k % (n + 1) === 0 ? 1 : 0)) }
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

/** CSS colour for a cell: accent for positive spillover, danger for negative, intensity from magnitude. */
export function heatBackground(value: number, isDiagonal: boolean): string {
  if (isDiagonal) return 'var(--fs-bg-sunken)'
  const pct = Math.round(Math.min(1, Math.abs(value) / 0.3) * 70)
  if (pct === 0) return 'transparent'
  const base = value >= 0 ? 'var(--fs-accent)' : 'var(--fs-danger)'
  return `color-mix(in srgb, ${base} ${pct}%, transparent)`
}

export const fmtPercent = (v: number) => (Math.round(v * 1e4) / 100).toString()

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
  }
  return best?.name ?? null
}

export function matchControls(samples: { id: string; name: string; params: ParamInfo[] }[]): {
  unstained: string | null
  controls: ControlMatch[]
} {
  const unstained = samples.find((s) => isUnstainedName(s.name))?.id ?? null
  return {
    unstained,
    controls: samples
      .filter((s) => s.id !== unstained)
      .map((s) => ({
        sampleId: s.id,
        sampleName: s.name,
        detector: matchControl(s.name, s.params),
      })),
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
