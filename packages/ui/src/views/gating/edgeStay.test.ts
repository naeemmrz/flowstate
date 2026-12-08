import { pointInPolygon } from '@flowstate/plot-engine'
import type { Shape } from '@flowstate/schemas'
import { describe, expect, it } from 'vitest'
import {
  alignOpenStretch,
  axisTop,
  clampArm,
  clampAtAxis,
  FAR,
  type FullExtent,
  isFar,
  openAtAxis,
  quadEnds,
  quadFrameHandles,
  quadGeom,
  quadSetUpdates,
  quadShapes,
  sidesAtAxis,
  signParts,
  snapPolygonToAxis,
  snapToAxis,
  tiltAtPoint,
  withArm,
} from './lib'

const full: FullExtent = { x: [0, 1000], y: [0, 1000] }

describe('gates that stay at the axis', () => {
  it('a side dragged past the end of the scale stops at the axis limit', () => {
    const r = clampAtAxis({ kind: 'rect', x: [-300, 400], y: [100, 1600] }, full, ['w', 'n'])
    expect(r).toEqual({ kind: 'rect', x: [0, 400], y: [100, axisTop(1000)] })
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

// a 500 px frame over the full extent: 2 scale units per pixel
const mapper = {
  xr: [0, 1000] as [number, number],
  yr: [0, 1000] as [number, number],
  box: { x: 0, y: 0, w: 500, h: 500 },
  px: (v: number) => v / 2,
  py: (v: number) => 500 - v / 2,
}
/** Max-exclusive, as the engine compares events (32-bit floats). */
const inRange = (v: number, lo: number, hi: number) => {
  const f = Math.fround(v)
  return f >= lo && f < hi
}

describe('a drag to the corner covers the whole plot', () => {
  it('sides let go a few px inside the frame end at the axis limit', () => {
    // the pointer let go 2 px inside the top-right corner
    const r = snapToAxis({ kind: 'rect', x: [-3, 996], y: [200, 996] }, mapper, full, [
      'w',
      'e',
      's',
      'n',
    ])
    expect(r).toEqual({ kind: 'rect', x: [-3, axisTop(1000)], y: [200, axisTop(1000)] })
  })
  it('sides well inside the frame keep their value; sides not dragged are not touched', () => {
    const r = snapToAxis({ kind: 'rect', x: [100, 980], y: [6, 996] }, mapper, full, [
      'w',
      'e',
      's',
    ])
    expect(r).toEqual({ kind: 'rect', x: [100, 980], y: [0, 996] })
  })
  it('no snapping on a zoomed view whose frame is not the end of the scale', () => {
    const zoomed = {
      ...mapper,
      xr: [200, 600] as [number, number],
      yr: [200, 600] as [number, number],
    }
    const r = snapToAxis({ kind: 'rect', x: [201, 599], y: [201, 599] }, zoomed, full, [
      'w',
      'e',
      's',
      'n',
    ])
    expect(r).toEqual({ kind: 'rect', x: [201, 599], y: [201, 599] })
  })
  it('events stored exactly at the top of the scale are in a gate that reaches it', () => {
    for (const hi of [1000, 262144, 4.5, 4.418539, 1e-3]) {
      const top = axisTop(hi)
      expect(top).toBeGreaterThan(hi)
      expect(inRange(hi, 0, top)).toBe(true)
      // beyond the axis stays out
      expect(inRange(hi * 1.001, 0, top)).toBe(false)
      expect(axisTop(top)).toBeGreaterThan(top)
    }
    expect(inRange(1000, 0, 1000)).toBe(false)
  })
  it('a side dragged past the top keeps the same bound, however often it is clamped', () => {
    const once = clampAtAxis({ kind: 'range', x: [100, 1500] }, { x: [0, 1000], y: null }, ['e'])
    expect(once).toEqual({ kind: 'range', x: [100, axisTop(1000)] })
    expect(clampAtAxis(once, { x: [0, 1000], y: null }, ['e'])).toEqual(once)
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

describe('turning the lines of a quadrant', () => {
  const g = { x: 100, y: 100, h: 0, v: 0, hl: 0, vb: 0, ux: 1000, uy: 1000 }
  it('an end dragged up or down gives the angle on the plot (scale units differ per axis)', () => {
    // the right end of the horizontal line pulled up by as much as it is long: 45 degrees
    expect(tiltAtPoint('hr', g, [1100, 1100])).toBeCloseTo(45, 0)
    // the left end pulled down turns the line the same way as the right end up
    expect(tiltAtPoint('hl', g, [-900, -900])).toBeCloseTo(45, 0)
    // the top of the vertical line pulled to the right leans it right (positive)
    expect(tiltAtPoint('vt', g, [600, 1100])).toBeGreaterThan(20)
  })
  it('snaps to straight near zero and holds at 75 degrees', () => {
    expect(tiltAtPoint('hr', g, [1100, 110])).toBe(0)
    expect(tiltAtPoint('hr', g, [100.5, 5000])).toBe(75)
    expect(tiltAtPoint('hr', g, [-5000, 100.5])).not.toBeNaN()
  })
  it('the set of four gates round-trips: tilt, then back to straight rectangles', () => {
    const members = (['ul', 'ur', 'll', 'lr'] as const).map((part, i) => ({
      id: `g${i}`,
      shape: quadShapes(100, 100, 0, 0)[part],
    }))
    const tilted = quadSetUpdates(members, { ...g, h: 20, v: -10, hl: 20, vb: -10 })
    expect(tilted).toHaveLength(4)
    expect(tilted[0]?.quadTilt).toMatchObject({ part: 'ul', h: 20, v: -10, ux: 1000, uy: 1000 })
    const asDocs = tilted.map((u) => ({
      shape: u.shape,
      ...(u.quadTilt ? { quadTilt: u.quadTilt } : {}),
    }))
    expect(quadGeom(asDocs[1] as (typeof asDocs)[number])).toMatchObject({
      x: 100,
      y: 100,
      h: 20,
      v: -10,
    })
    const straight = quadSetUpdates(
      tilted.map((u) => ({
        id: u.id,
        shape: u.shape,
        ...(u.quadTilt ? { quadTilt: u.quadTilt } : {}),
      })),
      g,
    )
    expect(straight.every((u) => u.quadTilt === null && u.shape.kind === 'rect')).toBe(true)
  })
  it('each line ends where it meets the frame', () => {
    const m = {
      px: (v: number) => v / 10,
      py: (v: number) => 100 - v / 10,
      box: { x: 0, y: 0, w: 100, h: 100 },
    }
    const e = quadEnds({ x: 500, y: 500, h: 0, v: 0, hl: 0, vb: 0, ux: 1000, uy: 1000 }, m)
    expect(e.hr).toEqual([100, 50])
    expect(e.hl?.[0]).toBeCloseTo(0)
    expect(e.vt?.[1]).toBeCloseTo(0)
    expect(e.vb?.[1]).toBeCloseTo(100)
  })
  it('tilt handles sit wherever a line crosses the frame, also with the centre out of view', () => {
    const m = {
      px: (v: number) => v / 10,
      py: (v: number) => 100 - v / 10,
      box: { x: 0, y: 0, w: 100, h: 100 },
    }
    const inside = quadFrameHandles(
      { x: 500, y: 500, h: 0, v: 0, hl: 0, vb: 0, ux: 1000, uy: 1000 },
      m,
    )
    expect(inside.map((q) => q.end).sort()).toEqual(['hl', 'hr', 'vb', 'vt'])
    expect(inside.find((q) => q.end === 'hr')?.at).toEqual([100, 50])
    // centre to the left of and below the view: the right half of the horizontal line and the
    // top half of the vertical line cross the frame; the other halves never enter it
    const out = quadFrameHandles(
      { x: -500, y: -500, h: 0, v: 0, hl: 0, vb: 0, ux: 1000, uy: 1000 },
      m,
    )
    expect(out.map((q) => q.end)).toEqual([])
    // a tilted line from a centre out of view enters at one edge and leaves at another
    const tilted = quadFrameHandles(
      { x: -200, y: 500, h: 20, v: 0, hl: 20, vb: 0, ux: 1000, uy: 1000 },
      m,
    )
    const hr = tilted.filter((q) => q.end === 'hr')
    expect(hr).toHaveLength(2)
    expect(hr[0]?.at[0]).toBeCloseTo(0)
    expect(hr[0]?.at[1]).toBeCloseTo(50 - 20 * Math.tan((20 * Math.PI) / 180), 1)
    expect(hr[1]?.at[0]).toBeCloseTo(100)
    expect(tilted.filter((q) => q.end === 'hl')).toHaveLength(0)
    expect(tilted.filter((q) => q.end === 'vt')).toHaveLength(0)
  })
})

describe('four arms of a quadrant turn one at a time', () => {
  const g = { x: 0, y: 0, h: 0, v: 0, hl: 0, vb: 0, ux: 1, uy: 1 }
  const parts = ['ul', 'ur', 'll', 'lr'] as const
  const inside = (s: Shape, p: [number, number]) =>
    s.kind === 'polygon' ? pointInPolygon(p, s.points) : false
  it('turning the right arm leaves the left arm where it was', () => {
    const q = quadShapes(0, 0, 30, 0, 1, 1, 0, 0)
    // left of the centre the horizontal arm is still flat: just above it is upper left
    expect(inside(q.ul, [-5, 0.2])).toBe(true)
    expect(inside(q.ll, [-5, -0.2])).toBe(true)
    // right of the centre it climbs at 30°: a point under the arm is lower right
    expect(inside(q.lr, [5, 2])).toBe(true)
    expect(inside(q.ur, [5, 3.5])).toBe(true)
    // every point belongs to exactly one quadrant
    for (const p of [
      [5, 2],
      [-5, 0.2],
      [0.3, 7],
      [-0.3, -7],
      [3, -3],
      [-40, 40],
    ] as [number, number][])
      expect(parts.filter((k) => inside(q[k], p))).toHaveLength(1)
  })
  it('a wedge wider than half a turn is still one region', () => {
    // right arm down 75°, top arm leaning left 75°: the upper right wedge spans 240°
    const q = quadShapes(0, 0, -75, -75, 1, 1, 0, 0)
    expect(inside(q.ur, [5, 5])).toBe(true)
    expect(inside(q.ur, [-5, 5])).toBe(true)
    expect(inside(q.ur, [-5, 1])).toBe(false)
    expect(inside(q.ur, [5, -0.5])).toBe(true)
    for (const p of [
      [5, 5],
      [-5, 5],
      [-5, -5],
      [1, -20],
      [-3, 30],
    ] as [number, number][])
      expect(parts.filter((k) => inside(q[k], p))).toHaveLength(1)
  })
  it('an arm dragged only turns itself and never crosses its neighbours', () => {
    expect(tiltAtPoint('hr', { ...g, ux: 1000, uy: 1000 }, [1000, 1000])).toBeCloseTo(45, 0)
    // the top arm leaning right 75° sits at 15° from the horizontal: the right arm stops 5° below
    const crowded = { ...g, v: 75 }
    expect(clampArm('hr', 45, crowded)).toBeCloseTo(10)
    expect(clampArm('hr', -30, crowded)).toBe(-30)
    // the left arm keeps clear of the bottom arm too
    // (the bottom arm leaning left at the bottom, 75°, points 15° below the left horizontal)
    expect(clampArm('hl', 75, { ...g, vb: 75 })).toBeCloseTo(10)
    expect(clampArm('hl', -75, { ...g, vb: 75 })).toBeCloseTo(-75)
    expect(clampArm('hl', 75, { ...g, vb: -75 })).toBeCloseTo(75)
    // one arm turned, saved and read back: the others stay straight
    const members = parts.map((part, i) => ({ id: `g${i}`, shape: quadShapes(0, 0, 0, 0)[part] }))
    const up = quadSetUpdates(members, withArm(g, 'hr', 20))
    expect(up[0]?.quadTilt).toMatchObject({ h: 20, hl: 0, v: 0 })
    const back = quadGeom({ shape: up[0]?.shape as Shape, quadTilt: up[0]?.quadTilt ?? undefined })
    expect(back).toMatchObject({ h: 20, hl: 0, v: 0, vb: 0 })
  })
  it('projects from before four arms read both halves of a line as one', () => {
    const old = quadGeom({
      shape: { kind: 'polygon', points: [] },
      quadTilt: { cx: 1, cy: 2, h: 12, v: -8 },
    })
    expect(old).toMatchObject({ h: 12, hl: 12, v: -8, vb: -8 })
  })
})

describe('a polygon drawn to the edge ends at the axis, as a rectangle does', () => {
  // vertices 3 px inside the left and top frame: both within the snap zone
  const pts: [number, number][] = [
    [6, 200],
    [400, 200],
    [400, 994],
    [6, 994],
  ]
  it('vertices let go next to the frame go to the axis limit', () => {
    expect(snapPolygonToAxis(pts, mapper, full)).toEqual([
      [0, 200],
      [400, 200],
      [400, axisTop(1000)],
      [0, axisTop(1000)],
    ])
  })
  it('the Inspector then offers to include the events beyond the axis', () => {
    expect(sidesAtAxis({ kind: 'polygon', points: pts }, full)).toEqual([])
    const snapped = snapPolygonToAxis(pts, mapper, full)
    expect(sidesAtAxis({ kind: 'polygon', points: snapped }, full)).toEqual(['w', 'n'])
  })
  it('only the dragged vertex moves, and vertices well inside stay', () => {
    expect(snapPolygonToAxis(pts, mapper, full, 1)).toEqual(pts)
    expect(snapPolygonToAxis(pts, mapper, full, 3)).toEqual([
      [6, 200],
      [400, 200],
      [400, 994],
      [0, axisTop(1000)],
    ])
  })
  it('no snapping on a zoomed view, and far-out vertices stay far', () => {
    const zoomed = { ...mapper, xr: [4, 600] as [number, number] }
    expect(snapPolygonToAxis([[6, 500]], zoomed, full)).toEqual([[6, 500]])
    expect(snapPolygonToAxis([[-FAR, 500]], mapper, full)).toEqual([[-FAR, 500]])
  })
})
