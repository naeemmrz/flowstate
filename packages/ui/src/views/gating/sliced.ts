import { type PixelImage, type PointShape, splatPoints } from '@flowstate/plot-engine'

/**
 * Time-sliced drawing of very large point sets: the same pixels as `splatPoints` /
 * `splatDensityPoints`, written in slices of about `SLICE_MS` with a yield to the event loop between,
 * so a million-event plot never holds the main thread for more than a few tens of milliseconds.
 */
export const SLICE_MS = 24
/** Point counts per inner step (a few ms each). */
const STEP = 16_384

let port: MessagePort | null = null
const waiting: (() => void)[] = []

/** Let the browser handle input and painting, then continue (a message task, not a clamped timer). */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (!port) {
      const ch = new MessageChannel()
      ch.port1.onmessage = () => waiting.shift()?.()
      port = ch.port2
    }
    waiting.push(resolve)
    port.postMessage(0)
  })
}

/** Budget of one drawing run: `tick` yields once the slice is used up and says whether to go on. */
export class Slicer {
  cancelled = false
  private t = performance.now()
  constructor(private readonly ms = SLICE_MS) {}
  async tick(): Promise<boolean> {
    if (performance.now() - this.t >= this.ms) {
      await yieldToMain()
      this.t = performance.now()
    }
    return !this.cancelled
  }
}

/** Splat the points in slices; `colorOf(i)` is the colour of the i-th point of `px`. */
export async function splatPointsSliced(
  s: Slicer,
  img: PixelImage,
  px: Float64Array,
  scale: number,
  size: number,
  shape: PointShape,
  colorOf: (i: number) => number,
  alpha = 1,
): Promise<boolean> {
  for (let a = 0; a < px.length; a += 2 * STEP) {
    const first = a >> 1
    splatPoints(
      img,
      px.subarray(a, Math.min(px.length, a + 2 * STEP)),
      scale,
      size,
      shape,
      (j) => colorOf(first + j),
      alpha,
    )
    if (!(await s.tick())) return false
  }
  return true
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

/**
 * Same result as `splatDensityPoints` (each event takes its bin's colour, denser colours drawn last),
 * done in slices. Returns false when cancelled.
 */
export async function splatDensityPointsSliced(
  s: Slicer,
  out: PixelImage,
  px: Float64Array,
  scale: number,
  w: number,
  h: number,
  img: ArrayLike<number>,
  nx: number,
  ny: number,
  shape: PointShape,
  size: number,
): Promise<boolean> {
  const n = px.length >> 1
  const keys = new Int32Array(n)
  let floorKey = -1
  for (let a = 0; a < n; a += STEP) {
    for (let i = a, e = Math.min(n, a + STEP); i < e; i++) {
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
    if (!(await s.tick())) return false
  }
  // counting sort on luminance: dense cores on top
  const lum = (k: number) => ((k >> 16) & 255) + ((k >> 8) & 255) + (k & 255)
  const counts = new Uint32Array(766)
  for (let a = 0; a < n; a += STEP) {
    for (let i = a, e = Math.min(n, a + STEP); i < e; i++) {
      const l = lum(keys[i] as number) + 1
      counts[l] = (counts[l] as number) + 1
    }
    if (!(await s.tick())) return false
  }
  for (let l = 1; l < counts.length; l++)
    counts[l] = (counts[l] as number) + (counts[l - 1] as number)
  const order = new Uint32Array(n)
  for (let a = 0; a < n; a += STEP) {
    for (let i = a, e = Math.min(n, a + STEP); i < e; i++) {
      const l = lum(keys[i] as number)
      const at = counts[l] as number
      order[at] = i
      counts[l] = at + 1
    }
    if (!(await s.tick())) return false
  }
  const sorted = new Float64Array(n * 2)
  for (let a = 0; a < n; a += STEP) {
    for (let j = a, e = Math.min(n, a + STEP); j < e; j++) {
      const i = order[j] as number
      sorted[2 * j] = px[2 * i] as number
      sorted[2 * j + 1] = px[2 * i + 1] as number
    }
    if (!(await s.tick())) return false
  }
  return splatPointsSliced(
    s,
    out,
    sorted,
    scale,
    size,
    shape,
    (j) => keys[order[j] as number] as number,
  )
}
