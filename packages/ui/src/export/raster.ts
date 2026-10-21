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

export const domRaster: Rasterizer = {
  async density(a) {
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
      drawDensityPoints(bctx, px, big.width, big.height, img, a.nx, a.ny, a.shape ?? 'circle', size)
      return big.toDataURL('image/png')
    }
    if (a.shape) {
      drawDensityMarkers(bctx, img, a.nx, a.ny, big.width, big.height, a.shape, a.sizeMul ?? 1)
      return big.toDataURL('image/png')
    }
    sctx.putImageData(new ImageData(img, a.nx, a.ny), 0, 0)
    bctx.imageSmoothingEnabled = true
    bctx.imageSmoothingQuality = 'high'
    bctx.drawImage(small, 0, 0, big.width, big.height)
    return big.toDataURL('image/png')
  },
  async dots(a) {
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
    return c.toDataURL('image/png')
  },
  async svgToPng(svg, width, height, scale) {
    const px = Math.min(scale, 8000 / Math.max(width, height))
    const img = new Image()
    const loaded = new Promise<void>((res, rej) => {
      img.onload = () => res()
      img.onerror = () => rej(new Error('The page could not be rasterised'))
    })
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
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
