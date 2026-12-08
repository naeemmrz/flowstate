import { describe, expect, it } from 'vitest'
import {
  densityScaleMax,
  edgeClampOf,
  histogramScale,
  nudgeLabels,
  onScaleMax,
  pileLabel,
  spreadLabels,
} from './index'

describe('off-scale piles', () => {
  it('histogram y scaling ignores the clamped edge bin and reports the pile', () => {
    const bins = [900, 1, 5, 10, 5, 1]
    const plain = histogramScale(bins)
    expect(plain.max).toBe(900)
    const s = histogramScale(bins, { clampedLow: true })
    expect(s.max).toBe(10)
    expect(s.low).toBe(900)
    expect(s.high).toBe(0)
    expect(s.counts[0]).toBe(0)
    const hi = histogramScale([1, 2, 3, 50], { clampedHigh: true })
    expect(hi.max).toBe(3)
    expect(hi.high).toBe(50)
    // Smoothing does not smear the pile into its neighbours.
    const sm = histogramScale(bins, { clampedLow: true }, 2)
    expect(sm.max).toBeLessThan(10)
    expect(sm.counts[1]).toBeLessThan(5)
  })

  it('density max skips the clamped edge column and row', () => {
    // 3x3, the bottom-left corner holds a big pile.
    const d = [500, 40, 1, 30, 7, 2, 1, 3, 4]
    expect(onScaleMax(d, 3, 3)).toBe(500)
    expect(onScaleMax(d, 3, 3, { clampedLow: true }, { clampedLow: true })).toBe(7)
    expect(onScaleMax(d, 3, 3, { clampedLow: true })).toBe(40)
  })

  it('finds which edge bin holds the clamp value', () => {
    expect(edgeClampOf(0, null, [0, 1], 100)).toEqual({ clampedLow: true, clampedHigh: false })
    expect(edgeClampOf(0, null, [0.2, 1], 100).clampedLow).toBe(false)
    expect(edgeClampOf(null, 1, [0, 1], 100).clampedHigh).toBe(true)
    expect(pileLabel(12, 100, 'low')).toBe('12% of events below axis minimum')
    expect(pileLabel(5, 1000, 'high')).toBe('0.5% of events above axis maximum')
  })

  it('nudges overlapping labels apart', () => {
    const off = nudgeLabels([
      { id: 'a', x: 100, y: 50, w: 60, h: 12 },
      { id: 'b', x: 110, y: 52, w: 60, h: 12 },
      { id: 'c', x: 300, y: 50, w: 60, h: 12 },
    ])
    expect(off.a).toBe(0)
    expect(Math.abs((off.b ?? 0) + 2)).toBeGreaterThanOrEqual(12)
    expect(off.c).toBe(0)
    // Near the bottom it moves up instead.
    const up = nudgeLabels(
      [
        { id: 'a', x: 100, y: 95, w: 60, h: 12 },
        { id: 'b', x: 100, y: 95, w: 60, h: 12 },
      ],
      0,
      100,
    )
    expect(up.b).toBeLessThan(0)
  })
  it('moves a label above its gate up, off its own outline, and down only at the top', () => {
    const a = { id: 'a', x: 100, y: 50, w: 60, h: 12 }
    const off = nudgeLabels([a, { id: 'b', x: 110, y: 52, w: 60, h: 12, up: true }], 0, 100)
    expect(off.b ?? 0).toBeLessThanOrEqual(-12)
    const top = nudgeLabels(
      [
        { ...a, y: 8 },
        { id: 'b', x: 110, y: 8, w: 60, h: 12, up: true },
      ],
      0,
      100,
    )
    expect(top.b ?? 0).toBeGreaterThan(0)
  })
  it('never leaves labels overlapping when one is stacked between two others', () => {
    // a above and c below leave no room between them: b goes past one of them, not onto either
    const boxes = [
      { id: 'a', x: 100, y: 30, w: 80, h: 12 },
      { id: 'c', x: 100, y: 52, w: 80, h: 12 },
      { id: 'b', x: 105, y: 40, w: 80, h: 30, up: true },
      { id: 'd', x: 95, y: 41, w: 60, h: 12, up: true },
    ]
    const off = spreadLabels(boxes, { top: 6, bottom: 200 })
    const at = boxes.map((b) => ({ ...b, y: b.y + (off[b.id]?.dy ?? 0) }))
    for (const [i, p] of at.entries())
      for (const q of at.slice(i + 1)) {
        const clear =
          Math.abs(p.y - q.y) >= (p.h + q.h) / 2 || Math.abs(p.x - q.x) >= (p.w + q.w) / 2
        expect(clear, `${p.id}/${q.id}`).toBe(true)
      }
    for (const p of at) expect(p.y).toBeGreaterThanOrEqual(6)
  })
  it('slides a label sideways when that is shorter than going past its neighbours', () => {
    // b overlaps a's right end by 10; above is c, so up is far and down lands on its own gate
    const boxes = [
      { id: 'a', x: 100, y: 50, w: 80, h: 12 },
      { id: 'c', x: 150, y: 36, w: 80, h: 12 },
      { id: 'b', x: 170, y: 50, w: 80, h: 12, up: true, slide: 40 },
    ]
    const off = spreadLabels(boxes, { top: 0, bottom: 200, left: 0, right: 400 })
    expect(off.b?.dy).toBe(0)
    expect(off.b?.dx).toBeGreaterThan(9)
    expect(off.b?.dx).toBeLessThan(13)
    // no slide allowed: it moves up or down instead
    const fixed = spreadLabels(
      boxes.map((b) => ({ ...b, slide: 0 })),
      { top: 0, bottom: 200 },
    )
    expect(fixed.b?.dx).toBe(0)
    expect(fixed.b?.dy).not.toBe(0)
  })
})

describe('pixel splatting', () => {
  it('stamps round and square markers and orders density colours', async () => {
    const { markerStamp, splatPoints, splatDensityPoints } = await import('./index')
    expect(markerStamp(1, 'circle').length / 2).toBe(1)
    expect(markerStamp(4, 'square').length / 2).toBe(16)
    expect(markerStamp(6, 'circle').length / 2).toBeLessThan(36)
    const img = { data: new Uint8ClampedArray(10 * 10 * 4), width: 10, height: 10 }
    splatPoints(img, [5, 5], 1, 1, 'square', () => 0xff0000)
    const o = (5 * 10 + 5) * 4
    expect([...img.data.slice(o, o + 4)]).toEqual([255, 0, 0, 255])
    // Half-transparent green over red blends.
    splatPoints(img, [5, 5], 1, 1, 'square', () => 0x00ff00, 0.5)
    expect(img.data[o]).toBeGreaterThan(100)
    expect(img.data[o + 1]).toBeGreaterThan(100)
    // Each event takes its bin colour.
    const dimg = new Uint8ClampedArray([10, 10, 10, 255, 200, 200, 0, 255])
    const out = { data: new Uint8ClampedArray(4 * 4 * 4), width: 4, height: 4 }
    expect(splatDensityPoints(out, [3, 1, 1, 1], 1, 4, 4, dimg, 2, 1, 'square', 1)).toBe(2)
    expect([...out.data.slice((1 * 4 + 3) * 4, (1 * 4 + 3) * 4 + 3)]).toEqual([200, 200, 0])
    expect([...out.data.slice((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 3)]).toEqual([10, 10, 10])
  })
})

describe('densityScaleMax', () => {
  it('ignores a pile on the low x edge, including what smoothing would spread from it', () => {
    const nx = 8
    const ny = 8
    const raw = new Float32Array(nx * ny)
    for (let iy = 0; iy < ny; iy++) raw[iy * nx] = 1000
    raw[4 * nx + 5] = 40
    const max = densityScaleMax(raw, nx, ny, { clampedLow: true }, {}, 1)
    expect(max).toBeLessThan(40)
    expect(max).toBeGreaterThan(5)
  })
})
