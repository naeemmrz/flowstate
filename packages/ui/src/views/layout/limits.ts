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
