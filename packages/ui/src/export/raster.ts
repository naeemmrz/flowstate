import {
  densityImage,
  drawDensityMarkers,
  drawDensityPoints,
  drawPointMarkers,
  type PointShape,
  smooth2d,
} from '@flowstate/plot-engine'

export interface DensityArgs {
  counts: ArrayLike<number>
  nx: number
  ny: number
  max: number
  lut: Uint8Array
  outW: number
  outH: number
  /** Draw each bin as a marker of this shape; unset keeps the smooth raster. */
  shape?: PointShape
  /** Marker size multiplier (1 = default). */
  sizeMul?: number
  /** Events (interleaved x,y in scale space) to draw as pseudocolour points instead of bin markers. */
  points?: Float32Array
  xr?: [number, number]
  yr?: [number, number]
  /** Point diameter in output pixels (with `points`). */
  size?: number
  /** Top of the colour scale (smoothed counts); unset uses the smoothed peak. */
  scaleMax?: number
}
export interface DotsArgs {
  /** Interleaved x,y in scale space. */
  points: Float32Array
  xr: [number, number]
  yr: [number, number]
  outW: number
  outH: number
  /** Dot edge in output pixels. */
  size: number
  color: string
  shape?: PointShape
}

/** Turns plot data into images. The DOM implementation is below; tests inject a fake. */
export interface Rasterizer {
  density(a: DensityArgs): Promise<string>
  dots(a: DotsArgs): Promise<string>
  svgToPng(svg: string, width: number, height: number, scale: number): Promise<Blob>
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  return c
}

/** Coverage (0..1) of a circle of diameter `size` centred on a pixel corner, in a d x d window (4 x 4 samples per pixel). */
function circleCoverage(size: number): { d: number; cov: Float32Array } {
  const d = Math.max(2, 2 * Math.ceil(size / 2 + 0.5))
  const cov = new Float32Array(d * d)
  const r2 = (size / 2) ** 2
  for (let y = 0; y < d; y++)
    for (let x = 0; x < d; x++) {
      let n = 0
      for (let sy = 0; sy < 4; sy++)
        for (let sx = 0; sx < 4; sx++) {
          const dx = x + (sx + 0.5) / 4 - d / 2
          const dy = y + (sy + 0.5) / 4 - d / 2
          if (dx * dx + dy * dy <= r2) n++
        }
      cov[y * d + x] = n / 16
    }
  return { d, cov }
}

/**
 * `drawDensityPoints` for circles into pixels: each event takes the colour of its density bin,
 * denser colours last, with anti-aliased edges (centres at whole pixels). Filling a canvas path of
 * a hundred thousand arcs costs several times more than writing the pixels.
 */
function splatDensityCircles(
  ctx: CanvasRenderingContext2D,
  px: ArrayLike<number>,
  w: number,
  h: number,
  img: ArrayLike<number>,
  nx: number,
  ny: number,
  size: number,
): void {
  const n = px.length >> 1
  const keys = new Int32Array(n)
  let floor = -1
  const lowest = () => {
    let best = 0x808080
    let bestL = Number.POSITIVE_INFINITY
    for (let o = 0; o + 3 < img.length; o += 4) {
      if ((img[o + 3] ?? 0) === 0) continue
      const l = (img[o] ?? 0) + (img[o + 1] ?? 0) + (img[o + 2] ?? 0)
      if (l < bestL) {
        bestL = l
        best = ((img[o] ?? 0) << 16) | ((img[o + 1] ?? 0) << 8) | (img[o + 2] ?? 0)
      }
    }
    return best
  }
  for (let i = 0; i < n; i++) {
    const ix = Math.min(nx - 1, Math.max(0, Math.floor(((px[2 * i] as number) / w) * nx)))
    const iy = Math.min(ny - 1, Math.max(0, Math.floor(((px[2 * i + 1] as number) / h) * ny)))
    const o = (iy * nx + ix) * 4
    if ((img[o + 3] ?? 0) === 0) {
      if (floor < 0) floor = lowest()
      keys[i] = floor
    } else keys[i] = ((img[o] ?? 0) << 16) | ((img[o + 1] ?? 0) << 8) | (img[o + 2] ?? 0)
  }
  // Dense cores on top: counting sort on the colour's brightness.
  const lum = (k: number) => ((k >> 16) & 255) + ((k >> 8) & 255) + (k & 255)
  const start = new Uint32Array(767)
  for (let i = 0; i < n; i++) {
    const l = lum(keys[i] as number) + 1
    start[l] = (start[l] as number) + 1
  }
  for (let l = 1; l < start.length; l++) start[l] = (start[l] as number) + (start[l - 1] as number)
  const order = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    const l = lum(keys[i] as number)
    const at = start[l] as number
    start[l] = at + 1
    order[at] = i
  }
  const out = ctx.createImageData(w, h)
  const data = out.data
  const { d, cov } = circleCoverage(size)
  for (let q = 0; q < n; q++) {
    const i = order[q] as number
    const cx = Math.round(px[2 * i] as number) - d / 2
    const cy = Math.round(px[2 * i + 1] as number) - d / 2
    const k = keys[i] as number
    const r = (k >> 16) & 255
    const g = (k >> 8) & 255
    const b = k & 255
    for (let y = 0; y < d; y++) {
      const yy = cy + y
      if (yy < 0 || yy >= h) continue
      for (let x = 0; x < d; x++) {
        const c = cov[y * d + x] as number
        const xx = cx + x
        if (c === 0 || xx < 0 || xx >= w) continue
        const o = (yy * w + xx) * 4
        if (c === 1) {
          data[o] = r
          data[o + 1] = g
          data[o + 2] = b
          data[o + 3] = 255
        } else {
          const da = (data[o + 3] as number) / 255
          const oa = c + da * (1 - c)
          data[o] = (r * c + (data[o] as number) * da * (1 - c)) / oa
          data[o + 1] = (g * c + (data[o + 1] as number) * da * (1 - c)) / oa
          data[o + 2] = (b * c + (data[o + 2] as number) * da * (1 - c)) / oa
          data[o + 3] = oa * 255
        }
      }
    }
  }
  ctx.putImageData(out, 0, 0)
}

function drawDensity(a: DensityArgs): HTMLCanvasElement {
  const small = canvas(a.nx, a.ny)
  const sctx = small.getContext('2d')
  const big = canvas(a.outW, a.outH)
  const bctx = big.getContext('2d')
  if (!sctx || !bctx) throw new Error('2D canvas is not available')
  const smoothed = smooth2d(a.counts, a.nx, a.ny, 1)
  let max = 0
  for (const v of smoothed) max = Math.max(max, v)
  if (a.scaleMax && a.scaleMax > 0) max = a.scaleMax
  const img = densityImage(smoothed, a.nx, a.ny, max, { lut: a.lut, ramp: 'sqrt', floor: 0.06 })
  if (a.points && a.xr && a.yr) {
    const sx = big.width / (a.xr[1] - a.xr[0] || 1)
    const sy = big.height / (a.yr[1] - a.yr[0] || 1)
    const px: number[] = []
    for (let i = 0; i + 1 < a.points.length; i += 2) {
      const x = ((a.points[i] as number) - a.xr[0]) * sx
      const y = big.height - ((a.points[i + 1] as number) - a.yr[0]) * sy
      if (x < 0 || y < 0 || x > big.width || y > big.height) continue
      px.push(x, y)
    }
    const size = a.size ?? 1.5
    if (a.shape === 'square')
      drawDensityPoints(bctx, px, big.width, big.height, img, a.nx, a.ny, 'square', size)
    else splatDensityCircles(bctx, px, big.width, big.height, img, a.nx, a.ny, Math.max(0.3, size))
    return big
  }
  if (a.shape) {
    drawDensityMarkers(bctx, img, a.nx, a.ny, big.width, big.height, a.shape, a.sizeMul ?? 1)
    return big
  }
  sctx.putImageData(new ImageData(img, a.nx, a.ny), 0, 0)
  bctx.imageSmoothingEnabled = true
  bctx.imageSmoothingQuality = 'high'
  bctx.drawImage(small, 0, 0, big.width, big.height)
  return big
}

function drawDots(a: DotsArgs): HTMLCanvasElement {
  const c = canvas(a.outW, a.outH)
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('2D canvas is not available')
  ctx.fillStyle = a.color
  const sx = c.width / (a.xr[1] - a.xr[0] || 1)
  const sy = c.height / (a.yr[1] - a.yr[0] || 1)
  const px: number[] = []
  for (let i = 0; i + 1 < a.points.length; i += 2) {
    const x = ((a.points[i] as number) - a.xr[0]) * sx
    const y = c.height - ((a.points[i + 1] as number) - a.yr[0]) * sy
    if (x < 0 || y < 0 || x > c.width || y > c.height) continue
    px.push(x, y)
  }
  drawPointMarkers(ctx, px, a.shape ?? 'square', a.size)
  return c
}

export const domRaster: Rasterizer = {
  async density(a) {
    return drawDensity(a).toDataURL('image/png')
  },
  async dots(a) {
    return drawDots(a).toDataURL('image/png')
  },
  async svgToPng(svg, width, height, scale) {
    const px = Math.min(scale, 8000 / Math.max(width, height))
    // The image is laid out at the pixel size it is drawn at (the viewBox keeps the page's units):
    // text laid out at the page's point size and then scaled up comes out letter-spaced and wider,
    // so a title that fits in the PDF could run off the PNG.
    const sized = svg.replace(/<svg\b[^>]*>/, (tag) =>
      !/\bviewBox=/.test(tag)
        ? tag
        : tag.replace(
            / width="[\d.]+(pt)?" height="[\d.]+(pt)?"/,
            ` width="${Math.round(width * px)}" height="${Math.round(height * px)}"`,
          ),
    )
    const img = new Image()
    const loaded = new Promise<void>((res, rej) => {
      img.onload = () => res()
      img.onerror = () => rej(new Error('The page could not be rasterised'))
    })
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`
    await loaded
    const c = canvas(width * px, height * px)
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('2D canvas is not available')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.drawImage(img, 0, 0, c.width, c.height)
    return new Promise<Blob>((res, rej) =>
      c.toBlob((b) => (b ? res(b) : rej(new Error('PNG encoding failed'))), 'image/png'),
    )
  },
}

/** Pixels of rasters held for a PDF, by `fsraw:` href. A PDF takes them uncompressed, so no PNG is encoded or decoded. */
const RAW = new Map<string, ImageData>()
export const RAW_HREF = /xlink:href="(fsraw:\d+)"/g
let rawCount = 0

export const takeRaw = (href: string): ImageData | undefined => RAW.get(href)
export const dropRaw = (href: string): void => {
  RAW.delete(href)
}

/** Rasteriser whose density and dot layers stay as pixels (`fsraw:` hrefs, see `pagesToPdf`); `release` frees any left. */
export function rawRasterizer(base: Rasterizer = domRaster): {
  raster: Rasterizer
  release: () => void
} {
  const mine = new Set<string>()
  const keep = (c: HTMLCanvasElement): string => {
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('2D canvas is not available')
    const href = `fsraw:${++rawCount}`
    RAW.set(href, ctx.getImageData(0, 0, c.width, c.height))
    mine.add(href)
    return href
  }
  return {
    raster: {
      ...base,
      density: async (a) => keep(drawDensity(a)),
      dots: async (a) => keep(drawDots(a)),
    },
    release: () => {
      for (const h of mine) RAW.delete(h)
      mine.clear()
    },
  }
}
