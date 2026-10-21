/** Axis limits typed in data units: `500K`, `0.5M`, `1e5`, `500000`, `-2k`. */
const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, g: 1e9 }

/**
 * Parse a typed limit. Empty or "auto" gives null (fit automatically); anything unreadable gives
 * undefined.
 */
export function parseLimit(raw: string): number | null | undefined {
  const t = raw
    .trim()
    .replace(/[,_\s]/g, '')
    .toLowerCase()
  if (t === '' || t === 'auto') return null
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([kmg]?)$/.exec(t)
  if (!m) return undefined
  const v = Number(m[1]) * (SUFFIX[m[2] ?? ''] ?? 1)
  return Number.isFinite(v) ? v : undefined
}

/** A limit as people type it: 500000 → `500K`, 1200000 → `1.2M`, 0.25 → `0.25`. */
export function formatLimit(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return ''
  const a = Math.abs(v)
  const trim = (x: number) => String(Number(x.toPrecision(7)))
  if (a >= 1e6) return `${trim(v / 1e6)}M`
  if (a >= 1e3) return `${trim(v / 1e3)}K`
  return trim(v)
}

/** What a limit is checked against: the axis scale and the parameter's range (data units). */
export interface LimitAxis {
  scale: string
  range: number
}

/**
 * Why `v`, typed for end `end` (0 min, 1 max) of an axis whose other end is `other` (null:
 * automatic), cannot be used; null when it can. Limits must lie in the scale's domain and near the
 * parameter's range, and the minimum must stay below the maximum.
 */
export function limitError(
  v: number | null,
  end: 0 | 1,
  other: number | null,
  axis: LimitAxis,
): string | null {
  if (v === null) return null
  if (axis.scale === 'log' && v <= 0) return 'A log axis needs values above 0'
  const top = Math.max(1, axis.range) * 2
  if (Math.abs(v) > top) return `Outside the parameter's range (up to ${formatLimit(top)})`
  if (end === 0) {
    if (other !== null && v >= other) return `Must be below the maximum (${formatLimit(other)})`
    if (other === null && v >= axis.range)
      return `Must be below the axis maximum (${formatLimit(axis.range)})`
  } else {
    if (other !== null && v <= other) return `Must be above the minimum (${formatLimit(other)})`
    if (other === null && v <= 0) return 'Must be above 0, or set a minimum first'
  }
  return null
}
