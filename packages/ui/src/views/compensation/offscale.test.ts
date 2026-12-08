import { describe, expect, it } from 'vitest'
import { offLabel, pileOffScale } from './offscale'

describe('off-scale piles in the compensation preview', () => {
  it('piles events beyond the range into the edge bin at their place along the edge', () => {
    const h = { nx: 4, ny: 4, max: 1, data: new Float32Array(16) }
    h.data[5] = 1
    // one inside, two far left at y = 0.9 (top row), one below and right
    const pts = [0.3, 0.3, -5, 0.9, -2, 0.95, 2, -1, Number.NaN, 0]
    const r = pileOffScale(h, pts, 8, [0, 1], [0, 1])
    // 4 finite points stand for 8 events: each counts 2
    expect(r.off).toEqual({ left: 4, right: 2, bottom: 2, top: 0, total: 8 })
    expect(r.h.data[12]).toBe(4) // left column, top row
    expect(r.h.data[3]).toBe(2) // right column, bottom row
    expect(r.h.max).toBe(4)
    expect(h.data[12]).toBe(0) // the input is left alone
  })
  it('labels a side', () => {
    expect(offLabel(831, 4357, 'low')).toBe('19% below axis')
    expect(offLabel(4, 5394, 'low')).toBe('0.07% below axis')
    expect(offLabel(0, 10, 'high')).toBeNull()
  })
})
