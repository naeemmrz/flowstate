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

/**
 * Separable Gaussian blur of a row-major field; `sigma` is in bins (0 returns a copy). The kernel
 * reaches 3 sigma, edges repeat their last value.
 */
export function gaussianBlur2d(
  src: ArrayLike<number>,
  nx: number,
  ny: number,
  sigma: number,
): Float32Array {
  const a = Float32Array.from(src)
  if (!(sigma > 0.01)) return a
  const r = Math.max(1, Math.ceil(sigma * 3))
  const k = new Float32Array(2 * r + 1)
  let sum = 0
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma))
    k[i + r] = v
    sum += v
  }
  for (let i = 0; i < k.length; i++) k[i] = (k[i] as number) / sum
  const h = new Float32Array(a.length)
  for (let iy = 0; iy < ny; iy++) {
    const row = iy * nx
    for (let ix = 0; ix < nx; ix++) {
      let acc = 0
      for (let t = -r; t <= r; t++) {
        acc += (k[t + r] as number) * (a[row + Math.min(nx - 1, Math.max(0, ix + t))] as number)
      }
      h[row + ix] = acc
    }
  }
  const v = new Float32Array(a.length)
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      let acc = 0
      for (let t = -r; t <= r; t++) {
        acc += (k[t + r] as number) * (h[Math.min(ny - 1, Math.max(0, iy + t)) * nx + ix] as number)
      }
      v[iy * nx + ix] = acc
    }
  }
  return v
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

/**
 * Closed contour polygons at `level` (for filled contours): the field is padded with a very low
 * border so every line closes, then segments are joined end to end. Each loop is a flat
 * [x0,y0,x1,y1,...] in the same grid coordinates as `contourSegments`; fill them with even-odd.
 */
export function contourLoops(
  field: ArrayLike<number>,
  nx: number,
  ny: number,
  level: number,
): number[][] {
  const px = nx + 2
  const py = ny + 2
  const pad = new Float32Array(px * py).fill(-1e9)
  for (let iy = 0; iy < ny; iy++)
    for (let ix = 0; ix < nx; ix++) pad[(iy + 1) * px + ix + 1] = field[iy * nx + ix] ?? 0
  const seg = contourSegments(pad, px, py, level)
  const key = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`
  const ends = new Map<string, number[]>()
  const n = seg.length / 4
  for (let i = 0; i < n; i++) {
    for (const e of [0, 1]) {
      const k = key(seg[i * 4 + e * 2] as number, seg[i * 4 + e * 2 + 1] as number)
      const l = ends.get(k)
      if (l) l.push(i * 2 + e)
      else ends.set(k, [i * 2 + e])
    }
  }
  const used = new Uint8Array(n)
  const out: number[][] = []
  for (let i = 0; i < n; i++) {
    if (used[i]) continue
    used[i] = 1
    const loop = [(seg[i * 4] as number) - 1, (seg[i * 4 + 1] as number) - 1]
    let tx = seg[i * 4 + 2] as number
    let ty = seg[i * 4 + 3] as number
    const start = key(seg[i * 4] as number, seg[i * 4 + 1] as number)
    for (;;) {
      loop.push(tx - 1, ty - 1)
      const k = key(tx, ty)
      if (k === start) break
      const next = (ends.get(k) ?? []).find((c) => !used[c >> 1])
      if (next === undefined) break
      const j = next >> 1
      used[j] = 1
      const o = next & 1 ? 0 : 2
      tx = seg[j * 4 + o] as number
      ty = seg[j * 4 + o + 1] as number
    }
    if (loop.length >= 6) out.push(loop)
  }
  return out
}

/**
 * Events whose bin lies below `level` in the smoothed field: the outliers shown as dots under the
 * contours. `points` is interleaved x,y in scale space.
 */
export function contourOutliers(
  points: Float32Array,
  field: ArrayLike<number>,
  nx: number,
  ny: number,
  xr: [number, number],
  yr: [number, number],
  level: number,
): Float32Array {
  const out = new Float32Array(points.length)
  let k = 0
  const sx = nx / (xr[1] - xr[0] || 1)
  const sy = ny / (yr[1] - yr[0] || 1)
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i] as number
    const y = points[i + 1] as number
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((x - xr[0]) * sx)))
    const iy = Math.min(ny - 1, Math.max(0, Math.floor((y - yr[0]) * sy)))
    if ((field[iy * nx + ix] ?? 0) < level) {
      out[k++] = x
      out[k++] = y
    }
  }
  return out.subarray(0, k)
}

export type PointShape = 'circle' | 'square'

/** The slice of CanvasRenderingContext2D the marker drawing needs (lets tests pass a recorder). */
export interface MarkerCtx {
  fillStyle: string | CanvasGradient | CanvasPattern
  fillRect(x: number, y: number, w: number, h: number): void
  beginPath(): void
  arc(x: number, y: number, r: number, a0: number, a1: number): void
  moveTo(x: number, y: number): void
  fill(): void
}

/** Marker diameter for one density bin, in cell widths, per shape (before the size multiplier). */
export const DENSITY_MARKER_SPAN: Record<PointShape, number> = { circle: 1.5, square: 1.15 }

/**
 * Draw each non-empty density bin of an RGBA image (as made by `densityImage`, row 0 at the top)
 * as a circle or square marker over a w×h area. `sizeMul` scales the marker (1 = default).
 * Returns the number of markers drawn.
 */
export function drawDensityMarkers(
  ctx: MarkerCtx,
  img: ArrayLike<number>,
  nx: number,
  ny: number,
  w: number,
  h: number,
  shape: PointShape,
  sizeMul = 1,
): number {
  const cw = w / nx
  const ch = h / ny
  const span = DENSITY_MARKER_SPAN[shape] * Math.max(0.05, sizeMul)
  const dw = Math.max(0.5, cw * span)
  const dh = Math.max(0.5, ch * span)
  // Low-density markers first so dense cores are drawn on top.
  const order: { o: number; k: number }[] = []
  for (let k = 0; k < nx * ny; k++) if ((img[k * 4 + 3] ?? 0) > 0) order.push({ o: k * 4, k })
  const lum = (o: number) => (img[o] ?? 0) + (img[o + 1] ?? 0) + (img[o + 2] ?? 0)
  order.sort((a, b) => lum(a.o) - lum(b.o))
  let last = -1
  for (const { o, k } of order) {
    const key = ((img[o] ?? 0) << 16) | ((img[o + 1] ?? 0) << 8) | (img[o + 2] ?? 0)
    if (key !== last) {
      ctx.fillStyle = `rgb(${img[o]},${img[o + 1]},${img[o + 2]})`
      last = key
    }
    const cx = ((k % nx) + 0.5) * cw
    const cy = (Math.floor(k / nx) + 0.5) * ch
    if (shape === 'square') ctx.fillRect(cx - dw / 2, cy - dh / 2, dw, dh)
    else {
      ctx.beginPath()
      ctx.moveTo(cx + dw / 2, cy)
      ctx.arc(cx, cy, dw / 2, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  return order.length
}

/** Fill points (interleaved x,y already in pixels) as circles or squares of the given diameter. */
export function drawPointMarkers(
  ctx: MarkerCtx,
  px: ArrayLike<number>,
  shape: PointShape,
  size: number,
): void {
  const s = Math.max(0.3, size)
  if (shape === 'square') {
    for (let i = 0; i + 1 < px.length; i += 2)
      ctx.fillRect((px[i] as number) - s / 2, (px[i + 1] as number) - s / 2, s, s)
    return
  }
  ctx.beginPath()
  for (let i = 0; i + 1 < px.length; i += 2) {
    const x = px[i] as number
    const y = px[i + 1] as number
    ctx.moveTo(x + s / 2, y)
    ctx.arc(x, y, s / 2, 0, Math.PI * 2)
  }
  ctx.fill()
}

/**
 * Pseudocolour points: draw events (interleaved x,y in pixels over a w×h area) as circles or
 * squares, each coloured by the density of the bin it falls in. `img` is an RGBA image as made by
 * `densityImage` (row 0 at the top). Events are drawn in density order so dense cores sit on top;
 * one path per colour keeps this fast for large event counts. Returns the number of points drawn.
 */
export function drawDensityPoints(
  ctx: MarkerCtx,
  px: ArrayLike<number>,
  w: number,
  h: number,
  img: ArrayLike<number>,
  nx: number,
  ny: number,
  shape: PointShape,
  size: number,
): number {
  const buckets = new Map<number, number[]>()
  let floorKey = -1
  for (let i = 0; i + 1 < px.length; i += 2) {
    const x = px[i] as number
    const y = px[i + 1] as number
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((x / w) * nx)))
    const iy = Math.min(ny - 1, Math.max(0, Math.floor((y / h) * ny)))
    const o = (iy * nx + ix) * 4
    let key: number
    if ((img[o + 3] ?? 0) === 0) {
      // An event in a bin that smoothing left empty still gets the lowest colour of the ramp.
      if (floorKey < 0) floorKey = lowestKey(img)
      key = floorKey
    } else key = ((img[o] ?? 0) << 16) | ((img[o + 1] ?? 0) << 8) | (img[o + 2] ?? 0)
    let b = buckets.get(key)
    if (!b) {
      b = []
      buckets.set(key, b)
    }
    b.push(x, y)
  }
  const lum = (k: number) => ((k >> 16) & 255) + ((k >> 8) & 255) + (k & 255)
  const keys = [...buckets.keys()].sort((a, b) => lum(a) - lum(b))
  let n = 0
  for (const k of keys) {
    const pts = buckets.get(k) as number[]
    ctx.fillStyle = `rgb(${(k >> 16) & 255},${(k >> 8) & 255},${k & 255})`
    drawPointMarkers(ctx, pts, shape, size)
    n += pts.length / 2
  }
  return n
}

function lowestKey(img: ArrayLike<number>): number {
  let best = -1
  let bestLum = Number.POSITIVE_INFINITY
  for (let o = 0; o + 3 < img.length; o += 4) {
    if ((img[o + 3] ?? 0) === 0) continue
    const l = (img[o] ?? 0) + (img[o + 1] ?? 0) + (img[o + 2] ?? 0)
    if (l < bestLum) {
      bestLum = l
      best = ((img[o] ?? 0) << 16) | ((img[o + 1] ?? 0) << 8) | (img[o + 2] ?? 0)
    }
  }
  return best < 0 ? 0x808080 : best
}

/** Pixel image the splat functions write into (an ImageData, or a test stand-in). */
export interface PixelImage {
  data: Uint8ClampedArray
  width: number
  height: number
}

/** Pixel offsets covered by a marker of `size` device pixels (always at least one pixel). */
export function markerStamp(size: number, shape: PointShape): Int32Array {
  const d = Math.max(1, Math.round(size))
  const r = d / 2
  const out: number[] = []
  for (let y = 0; y < d; y++) {
    for (let x = 0; x < d; x++) {
      const dx = x + 0.5 - r
      const dy = y + 0.5 - r
      if (shape === 'square' || d <= 2 || dx * dx + dy * dy <= r * r + 0.25)
        out.push(x - Math.floor(r - 0.5), y - Math.floor(r - 0.5))
    }
  }
  return Int32Array.from(out)
}

/**
 * Write markers straight into pixels: for the hundreds of thousands of events of a large sample this
 * is two orders of magnitude faster than canvas paths. `px` holds x,y pairs in CSS pixels, `scale`
 * is the device-pixel ratio, `size` the marker diameter in CSS pixels. `colorOf(i)` gives the packed
 * 0xRRGGBB colour of point i; `alpha` < 1 blends over what is already there.
 */
export function splatPoints(
  img: PixelImage,
  px: ArrayLike<number>,
  scale: number,
  size: number,
  shape: PointShape,
  colorOf: (i: number) => number,
  alpha = 1,
): void {
  const { data, width, height } = img
  const stamp = markerStamp(size * scale, shape)
  const a = Math.min(1, Math.max(0, alpha))
  const ia = 1 - a
  for (let i = 0; i + 1 < px.length; i += 2) {
    const cx = Math.floor((px[i] as number) * scale)
    const cy = Math.floor((px[i + 1] as number) * scale)
    const c = colorOf(i >> 1)
    const r = (c >> 16) & 255
    const g = (c >> 8) & 255
    const b = c & 255
    for (let k = 0; k < stamp.length; k += 2) {
      const x = cx + (stamp[k] as number)
      const y = cy + (stamp[k + 1] as number)
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const o = (y * width + x) * 4
      if (a >= 1) {
        data[o] = r
        data[o + 1] = g
        data[o + 2] = b
        data[o + 3] = 255
      } else {
        const da = (data[o + 3] as number) / 255
        const oa = a + da * ia
        data[o] = (r * a + (data[o] as number) * da * ia) / oa
        data[o + 1] = (g * a + (data[o + 1] as number) * da * ia) / oa
        data[o + 2] = (b * a + (data[o + 2] as number) * da * ia) / oa
        data[o + 3] = oa * 255
      }
    }
  }
}

/**
 * `drawDensityPoints` into pixels: each event takes its bin's colour, denser colours drawn last.
 * Returns the number of points drawn.
 */
export function splatDensityPoints(
  out: PixelImage,
  px: ArrayLike<number>,
  scale: number,
  w: number,
  h: number,
  img: ArrayLike<number>,
  nx: number,
  ny: number,
  shape: PointShape,
  size: number,
): number {
  const n = px.length >> 1
  const keys = new Int32Array(n)
  let floorKey = -1
  for (let i = 0; i < n; i++) {
    const x = px[2 * i] as number
    const y = px[2 * i + 1] as number
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((x / w) * nx)))
    const iy = Math.min(ny - 1, Math.max(0, Math.floor((y / h) * ny)))
    const o = (iy * nx + ix) * 4
    if ((img[o + 3] ?? 0) === 0) {
      if (floorKey < 0) floorKey = lowestKey(img)
      keys[i] = floorKey
    } else keys[i] = ((img[o] ?? 0) << 16) | ((img[o + 1] ?? 0) << 8) | (img[o + 2] ?? 0)
  }
  // Order events by colour brightness (dense cores on top) with a counting sort on luminance.
  const lum = (k: number) => ((k >> 16) & 255) + ((k >> 8) & 255) + (k & 255)
  const counts = new Uint32Array(766)
  for (let i = 0; i < n; i++) {
    const l = lum(keys[i] as number) + 1
    counts[l] = (counts[l] as number) + 1
  }
  for (let l = 1; l < counts.length; l++)
    counts[l] = (counts[l] as number) + (counts[l - 1] as number)
  const order = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    const l = lum(keys[i] as number)
    const at = counts[l] as number
    order[at] = i
    counts[l] = at + 1
  }
  const sorted = new Float32Array(n * 2)
  for (let j = 0; j < n; j++) {
    const i = order[j] as number
    sorted[2 * j] = px[2 * i] as number
    sorted[2 * j + 1] = px[2 * i + 1] as number
  }
  splatPoints(out, sorted, scale, size, shape, (j) => keys[order[j] as number] as number)
  return n
}
