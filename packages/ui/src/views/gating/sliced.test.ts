import { splatDensityPoints, splatPoints } from '@flowstate/plot-engine'
import { describe, expect, it } from 'vitest'
import { Slicer, splatDensityPointsSliced, splatPointsSliced } from './sliced'

const image = (w: number, h: number) => ({
  data: new Uint8ClampedArray(w * h * 4),
  width: w,
  height: h,
})

/** Deterministic points (CSS px) in a 200 x 120 box, clustered so densities differ. */
function points(n: number): Float64Array {
  let s = 12345
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
  const px = new Float64Array(n * 2)
  for (let i = 0; i < n; i++) {
    const c = rnd() < 0.7
    px[2 * i] = c ? 80 + 25 * (rnd() + rnd() - 1) : rnd() * 200
    px[2 * i + 1] = c ? 50 + 15 * (rnd() + rnd() - 1) : rnd() * 120
  }
  return px
}

/** 8 x 6 colour raster (RGBA) with a gradient; two bins left empty. */
function raster(): Uint8ClampedArray {
  const a = new Uint8ClampedArray(8 * 6 * 4)
  for (let i = 0; i < 48; i++) {
    a[4 * i] = 20 + 4 * i
    a[4 * i + 1] = 200 - 3 * i
    a[4 * i + 2] = 60 + i
    a[4 * i + 3] = i === 5 || i === 17 ? 0 : 255
  }
  return a
}

describe('time-sliced drawing', () => {
  it('draws exactly the pixels of the one-shot density splat (several slices)', async () => {
    const px = points(70_000) // more than 4 inner steps
    const a = image(400, 240)
    const b = image(400, 240)
    splatDensityPoints(a, px, 2, 200, 120, raster(), 8, 6, 'circle', 1.6)
    const done = await splatDensityPointsSliced(
      new Slicer(0),
      b,
      px,
      2,
      200,
      120,
      raster(),
      8,
      6,
      'circle',
      1.6,
    )
    expect(done).toBe(true)
    expect(b.data.every((v, i) => v === a.data[i])).toBe(true)
  })
  it('draws exactly the pixels of the one-shot splat, with alpha and square markers', async () => {
    const px = points(40_000)
    const a = image(400, 240)
    const b = image(400, 240)
    splatPoints(a, px, 2, 1.4, 'square', () => 0x336699, 0.5)
    await splatPointsSliced(new Slicer(0), b, px, 2, 1.4, 'square', () => 0x336699, 0.5)
    expect(b.data.every((v, i) => v === a.data[i])).toBe(true)
  })
  it('yields between slices and stops when cancelled', async () => {
    const px = points(60_000)
    let ticks = 0
    const s = new Slicer(0)
    const orig = s.tick.bind(s)
    s.tick = async () => {
      ticks++
      if (ticks === 2) s.cancelled = true
      return orig()
    }
    const img = image(400, 240)
    const done = await splatPointsSliced(s, img, px, 2, 1.4, 'circle', () => 0xffffff)
    expect(done).toBe(false)
    expect(ticks).toBe(2)
    // a 60,000-point draw is cut into several slices, each one a chance for other tasks to run
    let slices = 0
    const counting = new Slicer(0)
    const inner = counting.tick.bind(counting)
    counting.tick = () => {
      slices++
      return inner()
    }
    await splatPointsSliced(counting, image(400, 240), px, 2, 1.4, 'circle', () => 0xffffff)
    expect(slices).toBeGreaterThanOrEqual(4)
  })
})
