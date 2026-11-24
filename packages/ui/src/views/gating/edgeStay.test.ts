import { pointInPolygon } from '@flowstate/plot-engine'
import { describe, expect, it } from 'vitest'
import {
  alignOpenStretch,
  clampAtAxis,
  FAR,
  type FullExtent,
  isFar,
  openAtAxis,
  quadShapes,
  sidesAtAxis,
  signParts,
} from './lib'

const full: FullExtent = { x: [0, 1000], y: [0, 1000] }

describe('gates that stay at the axis', () => {
  it('a side dragged past the end of the scale stops at the axis limit', () => {
    const r = clampAtAxis({ kind: 'rect', x: [-300, 400], y: [100, 1600] }, full, ['w', 'n'])
    expect(r).toEqual({ kind: 'rect', x: [0, 400], y: [100, 1000] })
  })
  it('only the dragged sides are touched, and open sides stay open', () => {
    const r = clampAtAxis({ kind: 'rect', x: [-300, null], y: [100, 1600] }, full, ['e'])
    expect(r).toEqual({ kind: 'rect', x: [-300, null], y: [100, 1600] })
  })
  it('only the dragged polygon vertex is pulled back', () => {
    const p = clampAtAxis(
      {
        kind: 'polygon',
        points: [
          [-50, 500],
          [500, -80],
          [500, 500],
        ],
      },
      full,
      [],
      1,
    )
    expect(p).toEqual({
      kind: 'polygon',
      points: [
        [-50, 500],
        [500, 0],
        [500, 500],
      ],
    })
  })
})

describe('Include events beyond the axis', () => {
  it('finds the sides a closed gate ends on', () => {
    expect(sidesAtAxis({ kind: 'rect', x: [0, 400], y: [100, 1000] }, full)).toEqual(['w', 'n'])
    expect(sidesAtAxis({ kind: 'rect', x: [10, 400], y: [100, 900] }, full)).toEqual([])
    expect(sidesAtAxis({ kind: 'range', x: [300, 1000] }, { x: [0, 1000], y: null })).toEqual(['e'])
  })
  it('opens rect and range sides at the limit', () => {
    expect(openAtAxis({ kind: 'rect', x: [0, 400], y: [100, 1000] }, full)).toEqual({
      kind: 'rect',
      x: [null, 400],
      y: [100, null],
    })
  })
  it('runs a polygon stretch on the axis out to FAR, keeping the rest', () => {
    const shape = openAtAxis(
      {
        kind: 'polygon',
        points: [
          [200, 0],
          [400, 0],
          [400, 300],
          [200, 300],
        ],
      },
      full,
    )
    if (shape.kind !== 'polygon') throw new Error('not a polygon')
    expect(shape.points.some((p) => p[1] === -FAR)).toBe(true)
    expect(shape.points.filter((p) => !isFar(p[1])).every((p) => p[1] >= 0)).toBe(true)
    expect(sidesAtAxis(shape, full)).toEqual([])
  })
})

describe('editing a gate that runs on beyond the axis', () => {
  it('the far-out neighbour of a moved cut point follows it, keeping the stretch straight', () => {
    const pts: [number, number][] = [
      [100, 0],
      [100, -FAR],
      [400, -FAR],
      [400, 0],
      [400, 300],
      [100, 300],
    ]
    pts[3] = [450, 20]
    const out = alignOpenStretch(pts, 3)
    expect(out[2]).toEqual([450, -FAR])
    expect(out[1]).toEqual([100, -FAR])
  })
})

describe('raised signs in names', () => {
  const show = (n: string) =>
    signParts(n)
      .map((p) => (p.sup ? `^${p.text}` : p.text))
      .join('|')
  it('raises plus and minus signs after a marker, not hyphens inside names', () => {
    expect(show('CD3+ CD4-')).toBe('CD3|^+| CD4|^−')
    expect(show('CD3+CD4-')).toBe('CD3|^+|CD4|^−')
    expect(show('CD45RA++')).toBe('CD45RA|^++')
    expect(show('HLA-DR+')).toBe('HLA-DR|^+')
    expect(show('Live/Dead-')).toBe('Live/Dead|^−')
    expect(show('Lymphocytes')).toBe('Lymphocytes')
    expect(show('CD4-CD8')).toBe('CD4-CD8')
  })
})

describe('tilted quadrants', () => {
  const inside = (s: import('@flowstate/schemas').Shape, p: [number, number]) =>
    s.kind === 'polygon' && pointInPolygon(p, s.points as [number, number][])
  it('straight lines are the usual open rectangles', () => {
    const q = quadShapes(10, 20, 0, 0)
    expect(q.ur).toEqual({ kind: 'rect', x: [10, null], y: [20, null] })
    expect(q.ll).toEqual({ kind: 'rect', x: [null, 10], y: [null, 20] })
  })
  it('tilted lines split every event into exactly one quadrant', () => {
    const q = quadShapes(0, 0, 10, -5)
    const parts = Object.keys(q) as (keyof typeof q)[]
    for (const p of [
      [5, 1],
      [5, 0.2],
      [-5, 1],
      [-5, -3],
      [0.1, 4],
      [-0.1, -4],
      [1e6, 1e6],
      [-1e7, 3e5],
    ] as [number, number][])
      expect(parts.filter((k) => inside(q[k], p))).toHaveLength(1)
    // a point just above the turned horizontal line (y = x tan 10° = 0.88 at x = 5), right of the vertical
    expect(inside(q.ur, [5, 1])).toBe(true)
    expect(inside(q.lr, [5, 0.5])).toBe(true)
  })
})
