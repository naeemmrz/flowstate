import type { Shape } from '@flowstate/schemas'
import { smooth2d } from './density'
import type { Pt, Range } from './mapper'
import type { PolygonShape } from './shapes'

/** Row-major density grid (bottom row = lowest y) covering `xr` x `yr`. */
export interface Grid {
  data: ArrayLike<number>
  nx: number
  ny: number
  xr: Range
  yr: Range
}

/** Bin an interleaved [x0,y0,x1,y1,...] point list into a grid. */
export function gridFromPoints(pts: Float32Array, xr: Range, yr: Range, nx = 128, ny = 128): Grid {
  const data = new Float32Array(nx * ny)
  const dx = xr[1] - xr[0] || 1
  const dy = yr[1] - yr[0] || 1
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const ix = Math.floor((((pts[i] as number) - xr[0]) / dx) * nx)
    const iy = Math.floor((((pts[i + 1] as number) - yr[0]) / dy) * ny)
    if (ix >= 0 && ix < nx && iy >= 0 && iy < ny) data[iy * nx + ix] = (data[iy * nx + ix] ?? 0) + 1
  }
  return { data, nx, ny, xr, yr }
}

export interface MagneticOptions {
  /** Vertices of the result. */
  vertices?: number
  /** Edge sits where density falls to this fraction of the local peak. */
  fraction?: number
  /** Smoothing passes applied to the field before thresholding. */
  smooth?: number
}

/**
 * "Magnetic" selection: snap a many-vertex polygon around the density blob under `seed` (scale
 * coordinates). Climbs to the local peak, thresholds at a fraction of it, flood-fills the connected
 * region, then traces its outline with rays from the region's centroid (smoothed radii).
 * Returns `null` when there is no data near the seed.
 */
export function magneticPolygon(
  grid: Grid,
  seed: Pt,
  opts: MagneticOptions = {},
): PolygonShape | null {
  const { nx, ny, xr, yr } = grid
  const n = opts.vertices ?? 64
  const f = smooth2d(grid.data, nx, ny, opts.smooth ?? 2)
  const at = (ix: number, iy: number) =>
    ix < 0 || iy < 0 || ix >= nx || iy >= ny ? 0 : (f[iy * nx + ix] ?? 0)
  const sx = Math.min(nx - 1, Math.max(0, Math.floor(((seed[0] - xr[0]) / (xr[1] - xr[0])) * nx)))
  const sy = Math.min(ny - 1, Math.max(0, Math.floor(((seed[1] - yr[0]) / (yr[1] - yr[0])) * ny)))

  // Hill-climb to the local peak (bounded, so a click in empty space does not wander far).
  let cx = sx
  let cy = sy
  for (let step = 0; step < 40; step++) {
    let best = at(cx, cy)
    let bx = cx
    let by = cy
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const v = at(cx + dx, cy + dy)
        if (v > best) {
          best = v
          bx = cx + dx
          by = cy + dy
        }
      }
    if (bx === cx && by === cy) break
    cx = bx
    cy = by
  }
  const peak = at(cx, cy)
  if (!(peak > 0)) return null
  const level = peak * (opts.fraction ?? 0.15)

  // Connected region above the level.
  const mask = new Uint8Array(nx * ny)
  const stack = [cy * nx + cx]
  mask[cy * nx + cx] = 1
  let sumX = 0
  let sumY = 0
  let cnt = 0
  while (stack.length) {
    const k = stack.pop() as number
    const ix = k % nx
    const iy = (k - ix) / nx
    sumX += ix
    sumY += iy
    cnt++
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const jx = ix + dx
      const jy = iy + dy
      if (jx < 0 || jy < 0 || jx >= nx || jy >= ny) continue
      const j = jy * nx + jx
      if (!mask[j] && at(jx, jy) >= level) {
        mask[j] = 1
        stack.push(j)
      }
    }
  }
  if (cnt < 3) return null
  let ox = sumX / cnt
  let oy = sumY / cnt
  if (!mask[Math.round(oy) * nx + Math.round(ox)]) {
    ox = cx
    oy = cy
  }
  const inMask = (x: number, y: number) => {
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    return ix >= 0 && iy >= 0 && ix < nx && iy < ny && mask[iy * nx + ix] === 1
  }
  ox += 0.5
  oy += 0.5

  // Rays: radius = last point of the contiguous run of masked cells (tolerates 1-cell gaps).
  const rad: number[] = []
  const maxR = Math.hypot(nx, ny)
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2
    const ux = Math.cos(t)
    const uy = Math.sin(t)
    let r = 0
    let gap = 0
    for (let s = 0.5; s < maxR; s += 0.5) {
      if (inMask(ox + ux * s, oy + uy * s)) {
        r = s
        gap = 0
      } else if (++gap > 2) break
    }
    rad.push(Math.max(r, 0.75))
  }
  // Circular smoothing keeps the outline from jittering with the grid.
  const sm = rad.map((_, i) => {
    let acc = 0
    for (let k = -2; k <= 2; k++) acc += rad[(i + k + n) % n] as number
    return acc / 5
  })
  const points: Pt[] = sm.map((r, i) => {
    const t = (i / n) * Math.PI * 2
    const gx = ox + Math.cos(t) * (r + 0.5)
    const gy = oy + Math.sin(t) * (r + 0.5)
    return [xr[0] + (gx / nx) * (xr[1] - xr[0]), yr[0] + (gy / ny) * (yr[1] - yr[0])]
  })
  return { kind: 'polygon', points }
}

/** Uniformly grow (factor > 1) or shrink (factor < 1) a gate about its centre. `null` if it cannot be scaled. */
export function scaleShape(shape: Shape, factor: number): Shape | null {
  switch (shape.kind) {
    case 'polygon': {
      const k = shape.points.length
      if (k === 0) return null
      let cx = 0
      let cy = 0
      for (const [x, y] of shape.points) {
        cx += x
        cy += y
      }
      cx /= k
      cy /= k
      return {
        kind: 'polygon',
        points: shape.points.map(([x, y]) => [cx + (x - cx) * factor, cy + (y - cy) * factor]),
      }
    }
    case 'ellipse':
      return { ...shape, a: shape.a * factor, b: shape.b * factor }
    case 'rect': {
      const grow = (b: [number | null, number | null]): [number | null, number | null] => {
        if (b[0] === null || b[1] === null) return b
        const c = (b[0] + b[1]) / 2
        const h = ((b[1] - b[0]) / 2) * factor
        return [c - h, c + h]
      }
      return { ...shape, x: grow(shape.x), y: grow(shape.y) }
    }
    case 'range': {
      const [a, b] = shape.x
      if (a === null || b === null) return null
      const c = (a + b) / 2
      const h = ((b - a) / 2) * factor
      return { kind: 'range', x: [c - h, c + h] }
    }
    default:
      return null
  }
}
