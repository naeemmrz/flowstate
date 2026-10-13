import { VIRIDIS_LUT } from './colors'

export type Ramp = 'log' | 'sqrt' | 'linear'

/** Map a count to 0..1 intensity. */
export function intensity(count: number, max: number, ramp: Ramp): number {
  if (count <= 0 || max <= 0) return 0
  const r = Math.min(1, count / max)
  switch (ramp) {
    case 'log':
      return Math.log1p(count) / Math.log1p(max)
    case 'sqrt':
      return Math.sqrt(r)
    case 'linear':
      return r
  }
}

/**
 * Counts (row-major, iy=0 is the BOTTOM row) to RGBA pixels with row 0 at the TOP, as canvas expects.
 * Empty cells are fully transparent so the plot background shows through.
 */
export function densityImage(
  counts: ArrayLike<number>,
  nx: number,
  ny: number,
  max: number,
  opts: { ramp?: Ramp; lut?: Uint8Array; floor?: number } = {},
): Uint8ClampedArray<ArrayBuffer> {
  const lut = opts.lut ?? VIRIDIS_LUT
  const ramp = opts.ramp ?? 'sqrt'
  const floor = opts.floor ?? 0.08
  const out = new Uint8ClampedArray(new ArrayBuffer(nx * ny * 4))
  for (let iy = 0; iy < ny; iy++) {
    const row = ny - 1 - iy
    for (let ix = 0; ix < nx; ix++) {
      const c = counts[iy * nx + ix] ?? 0
      if (c <= 0) continue
      const t = floor + (1 - floor) * intensity(c, max, ramp)
      const li = Math.min(255, Math.max(0, Math.round(t * 255))) * 3
      const o = (row * nx + ix) * 4
      out[o] = lut[li] ?? 0
      out[o + 1] = lut[li + 1] ?? 0
      out[o + 2] = lut[li + 2] ?? 0
      out[o + 3] = 255
    }
  }
  return out
}

/** Gaussian-ish smoothing with a binomial kernel; `passes` repetitions. */
export function smooth1d(src: ArrayLike<number>, passes = 2): Float32Array {
  let a = Float32Array.from(src)
  for (let p = 0; p < passes; p++) {
    const b = new Float32Array(a.length)
    for (let i = 0; i < a.length; i++) {
      const l = a[Math.max(0, i - 1)] ?? 0
      const r = a[Math.min(a.length - 1, i + 1)] ?? 0
      b[i] = 0.25 * l + 0.5 * (a[i] ?? 0) + 0.25 * r
    }
    a = b
  }
  return a
}

export function smooth2d(src: ArrayLike<number>, nx: number, ny: number, passes = 1): Float32Array {
  let a = Float32Array.from(src)
  for (let p = 0; p < passes; p++) {
    const h = new Float32Array(a.length)
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const l = a[iy * nx + Math.max(0, ix - 1)] ?? 0
        const r = a[iy * nx + Math.min(nx - 1, ix + 1)] ?? 0
        h[iy * nx + ix] = 0.25 * l + 0.5 * (a[iy * nx + ix] ?? 0) + 0.25 * r
      }
    }
    const v = new Float32Array(a.length)
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const u = h[Math.max(0, iy - 1) * nx + ix] ?? 0
        const d = h[Math.min(ny - 1, iy + 1) * nx + ix] ?? 0
        v[iy * nx + ix] = 0.25 * u + 0.5 * (h[iy * nx + ix] ?? 0) + 0.25 * d
      }
    }
    a = v
  }
  return a
}

/** Log-spaced contour levels as fractions of the maximum density, densest last. */
export function contourLevels(max: number, n = 8): number[] {
  if (max <= 0) return []
  const lo = Math.max(1e-3, 2 / max)
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const f = lo * (0.9 / lo) ** (i / Math.max(1, n - 1))
    out.push(f * max)
  }
  return out
}

/**
 * Marching squares over a row-major field. Returns line segments as flat [x0,y0,x1,y1,...] in
 * cell-centre grid coordinates (x = ix, y = iy, bottom row = 0) with linear interpolation.
 */
export function contourSegments(
  field: ArrayLike<number>,
  nx: number,
  ny: number,
  level: number,
): number[] {
  const segs: number[] = []
  const v = (ix: number, iy: number) => field[iy * nx + ix] ?? 0
  const lerp = (a: number, b: number) => {
    const d = b - a
    return Math.abs(d) < 1e-12 ? 0.5 : (level - a) / d
  }
  for (let iy = 0; iy < ny - 1; iy++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = v(ix, iy) // bottom-left
      const b = v(ix + 1, iy) // bottom-right
      const c = v(ix + 1, iy + 1) // top-right
      const d = v(ix, iy + 1) // top-left
      let code = 0
      if (a >= level) code |= 1
      if (b >= level) code |= 2
      if (c >= level) code |= 4
      if (d >= level) code |= 8
      if (code === 0 || code === 15) continue
      const bot: [number, number] = [ix + lerp(a, b), iy]
      const right: [number, number] = [ix + 1, iy + lerp(b, c)]
      const top: [number, number] = [ix + lerp(d, c), iy + 1]
      const left: [number, number] = [ix, iy + lerp(a, d)]
      const seg = (p: [number, number], q: [number, number]) => segs.push(p[0], p[1], q[0], q[1])
      switch (code) {
        case 1:
        case 14:
          seg(left, bot)
          break
        case 2:
        case 13:
          seg(bot, right)
          break
        case 3:
        case 12:
          seg(left, right)
          break
        case 4:
        case 11:
          seg(right, top)
          break
        case 6:
        case 9:
          seg(bot, top)
          break
        case 7:
        case 8:
          seg(left, top)
          break
        case 5:
          seg(left, top)
          seg(bot, right)
          break
        case 10:
          seg(left, bot)
          seg(right, top)
          break
      }
    }
  }
  return segs
}
