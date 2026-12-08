/** Events off the scale of a compensation preview, by side. */
export interface OffScale {
  left: number
  right: number
  bottom: number
  top: number
  total: number
}

/**
 * A preview histogram with the events beyond its range piled into the edge bins at their place
 * along the edge (as FlowJo draws them on the axis), counted by side. An over-compensated
 * population (a single stain pushed far below zero in another detector) then shows as a stripe
 * on the edge instead of vanishing. `points` are (x, y) pairs in scale units, a subsample of
 * `total` events: each counts total / subsample.
 */
export function pileOffScale(
  h: { nx: number; ny: number; max: number; data: Float32Array },
  points: ArrayLike<number>,
  total: number,
  xr: [number, number],
  yr: [number, number],
): { h: { nx: number; ny: number; max: number; data: Float32Array }; off: OffScale } {
  const off: OffScale = { left: 0, right: 0, bottom: 0, top: 0, total }
  let finite = 0
  for (let i = 0; i + 1 < points.length; i += 2)
    if (Number.isFinite(points[i] as number) && Number.isFinite(points[i + 1] as number)) finite++
  const w = finite > 0 && total > finite ? total / finite : 1
  const data = Float32Array.from(h.data)
  const { nx, ny } = h
  const bin = (v: number, r: [number, number], n: number) =>
    Math.min(n - 1, Math.max(0, Math.floor(((v - r[0]) / (r[1] - r[0])) * n)))
  let max = h.max
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i] as number
    const y = points[i + 1] as number
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const outX = x < xr[0] ? -1 : x > xr[1] ? 1 : 0
    const outY = y < yr[0] ? -1 : y > yr[1] ? 1 : 0
    if (!outX && !outY) continue
    if (outX < 0) off.left += w
    if (outX > 0) off.right += w
    if (outY < 0) off.bottom += w
    if (outY > 0) off.top += w
    const k = bin(y, yr, ny) * nx + bin(x, xr, nx)
    data[k] = (data[k] ?? 0) + w
    max = Math.max(max, data[k] as number)
  }
  for (const s of ['left', 'right', 'bottom', 'top'] as const) off[s] = Math.round(off[s])
  return { h: { nx, ny, max, data }, off }
}

/** "20% below axis" for a side, or null when nothing is off the scale there. */
export function offLabel(n: number, total: number, side: 'low' | 'high'): string | null {
  if (n <= 0 || total <= 0) return null
  const p = (100 * n) / total
  const pct = p >= 10 ? p.toFixed(0) : p >= 1 ? p.toFixed(1) : p.toPrecision(1)
  return `${pct}% ${side === 'low' ? 'below' : 'above'} axis`
}
