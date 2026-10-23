import type { Shape } from '@flowstate/schemas'
import { describe, expect, it } from 'vitest'
import {
  contourLevels,
  contourLoops,
  contourOutliers,
  contourPlan,
  contourSegments,
  densityImage,
  distToSegment,
  dragShape,
  drawDensityMarkers,
  drawDensityPoints,
  drawPointMarkers,
  ellipseFromDrag,
  ellipsePolygon,
  gateColor,
  gaussianBlur2d,
  gridFromPoints,
  hitTestQuad,
  hitTestShape,
  insertVertex,
  layoutTicks,
  magneticPolygon,
  makeLut,
  makeMapper,
  OKABE_ITO,
  type Pt,
  pointInEllipse,
  pointInPolygon,
  quadShapes,
  quadSplit,
  rectFromDrag,
  removeVertex,
  scaleShape,
  smooth1d,
  toPolygon,
  VIRIDIS_LUT,
  viridis,
} from './index'

const m = makeMapper({ x: 50, y: 10, w: 400, h: 300 }, [0, 1], [0, 1])

describe('mapper', () => {
  it('maps scale <-> pixel with y flipped and round-trips', () => {
    expect(m.px(0)).toBe(50)
    expect(m.px(1)).toBe(450)
    expect(m.py(0)).toBe(310)
    expect(m.py(1)).toBe(10)
    for (const v of [0, 0.25, 0.9]) {
      expect(m.vx(m.px(v))).toBeCloseTo(v, 12)
      expect(m.vy(m.py(v))).toBeCloseTo(v, 12)
    }
    expect(m.toVal(m.toPx([0.3, 0.7]))[1]).toBeCloseTo(0.7, 12)
  })
})

describe('colours', () => {
  it('viridis endpoints match the reference map', () => {
    const [r0, g0, b0] = viridis(0)
    expect(r0).toBeGreaterThan(60)
    expect(r0).toBeLessThan(80)
    expect(g0).toBeLessThan(10)
    expect(b0).toBeGreaterThan(75)
    const [r1, g1, b1] = viridis(1)
    expect(r1).toBeGreaterThan(240)
    expect(g1).toBeGreaterThan(225)
    expect(b1).toBeLessThan(50)
    expect(VIRIDIS_LUT.length).toBe(768)
    expect(makeLut().length).toBe(768)
  })
  it('gate colours cycle through the Okabe-Ito palette in fixed order', () => {
    expect(gateColor(0)).toBe(OKABE_ITO[0])
    expect(gateColor(8)).toBe(OKABE_ITO[0])
    expect(gateColor(-1)).toBe(OKABE_ITO[7])
  })
})

describe('density', () => {
  it('flips rows so iy=0 (bottom) lands in the last image row; empty cells transparent', () => {
    // 2x2, only bottom-left (ix0,iy0) populated
    const img = densityImage([5, 0, 0, 0], 2, 2, 5, { ramp: 'linear' })
    const alpha = (row: number, col: number) => img[(row * 2 + col) * 4 + 3]
    expect(alpha(1, 0)).toBe(255)
    expect(alpha(0, 0)).toBe(0)
    expect(alpha(0, 1)).toBe(0)
    expect(alpha(1, 1)).toBe(0)
  })
  it('denser cells map to brighter colours', () => {
    const img = densityImage([1, 100], 2, 1, 100, { ramp: 'log' })
    expect(img[1 + 4] as number).toBeGreaterThan(img[1] as number) // green channel rises along viridis
  })
  it('smoothing conserves mass in the interior', () => {
    const a = Float32Array.from([0, 0, 0, 10, 0, 0, 0])
    const s = smooth1d(a, 1)
    expect(s.reduce((x, y) => x + y, 0)).toBeCloseTo(10, 5)
    expect(s[3]).toBeCloseTo(5, 5)
  })
  it('contours: a plateau produces a closed ring of segments, none outside', () => {
    const nx = 9
    const field = new Float32Array(nx * nx)
    for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) field[y * nx + x] = 1
    const segs = contourSegments(field, nx, nx, 0.5)
    expect(segs.length).toBeGreaterThan(0)
    expect(segs.length % 4).toBe(0)
    for (let i = 0; i < segs.length; i += 2) {
      expect(segs[i] as number).toBeGreaterThan(2)
      expect(segs[i] as number).toBeLessThan(6)
    }
    expect(contourSegments(new Float32Array(nx * nx), nx, nx, 0.5)).toEqual([])
    const lv = contourLevels(1000, 5)
    expect(lv).toHaveLength(5)
    expect(lv[0] as number).toBeLessThan(lv[4] as number)
  })
  it('gaussian blur keeps the total, spreads a spike symmetrically, sigma 0 is a copy', () => {
    const nx = 21
    const a = new Float32Array(nx * nx)
    a[10 * nx + 10] = 100
    const b = gaussianBlur2d(a, nx, nx, 1.5)
    expect(b.reduce((x, y) => x + y, 0)).toBeCloseTo(100, 3)
    expect(b[10 * nx + 10] as number).toBeLessThan(100)
    expect(b[10 * nx + 9] as number).toBeCloseTo(b[10 * nx + 11] as number, 5)
    expect(b[9 * nx + 10] as number).toBeCloseTo(b[10 * nx + 11] as number, 5)
    const copy = gaussianBlur2d(a, nx, nx, 0)
    expect([...copy]).toEqual([...a])
    // more smoothing lowers the peak
    const c = gaussianBlur2d(a, nx, nx, 3)
    expect(c[10 * nx + 10] as number).toBeLessThan(b[10 * nx + 10] as number)
  })
  it('contour plan: requested number of levels, rising, below the peak; smoothing lowers the peak', () => {
    const nx = 32
    const raw = new Float32Array(nx * nx)
    for (let y = 14; y <= 17; y++) for (let x = 14; x <= 17; x++) raw[y * nx + x] = 50
    for (const n of [3, 9, 20]) {
      const { levels } = contourPlan(raw, raw, nx, nx, {}, {}, { levels: n, smooth: 1 })
      expect(levels).toHaveLength(n)
      for (let i = 1; i < n; i++)
        expect(levels[i] as number).toBeGreaterThan(levels[i - 1] as number)
      expect(levels[n - 1] as number).toBeLessThan(50)
    }
    const sharp = contourPlan(raw, raw, nx, nx, {}, {}, { levels: 5, smooth: 0 })
    const soft = contourPlan(raw, raw, nx, nx, {}, {}, { levels: 5, smooth: 3 })
    expect(soft.levels[4] as number).toBeLessThan(sharp.levels[4] as number)
  })
  it('contour loops close around a plateau; outliers are events below the lowest level', () => {
    const nx = 9
    const field = new Float32Array(nx * nx)
    for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) field[y * nx + x] = 1
    const loops = contourLoops(field, nx, nx, 0.5)
    expect(loops).toHaveLength(1)
    const l = loops[0] as number[]
    expect(l[0]).toBeCloseTo(l[l.length - 2] as number, 5)
    expect(l[1]).toBeCloseTo(l[l.length - 1] as number, 5)
    // a plateau touching the border still closes
    const edge = new Float32Array(nx * nx).fill(1)
    expect(contourLoops(edge, nx, nx, 0.5)).toHaveLength(1)
    const pts = Float32Array.from([4.5, 4.5, 0.5, 0.5, 8.5, 8.5])
    const out = contourOutliers(pts, field, nx, nx, [0, 9], [0, 9], 0.5)
    expect([...out]).toEqual([0.5, 0.5, 8.5, 8.5])
  })
})

describe('ticks', () => {
  it('thins crowded major labels and keeps order', () => {
    const ticks = Array.from({ length: 10 }, (_, i) => ({
      value: i / 9,
      label: `${i}`,
      major: true,
    }))
    const laid = layoutTicks(ticks, (v) => 100 * v, 0, 1, 34)
    const labelled = laid.filter((t) => t.labelled)
    expect(labelled.length).toBeLessThan(10)
    for (let i = 1; i < labelled.length; i++)
      expect((labelled[i]?.px as number) - (labelled[i - 1]?.px as number)).toBeGreaterThanOrEqual(
        34,
      )
  })
  it('drops out-of-range ticks', () => {
    const laid = layoutTicks([{ value: 2, label: 'x', major: true }], (v) => v, 0, 1)
    expect(laid).toHaveLength(0)
  })
})

describe('geometry', () => {
  it('point in polygon agrees with an axis-aligned square', () => {
    const sq: Pt[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]
    expect(pointInPolygon([5, 5], sq)).toBe(true)
    expect(pointInPolygon([11, 5], sq)).toBe(false)
    expect(pointInPolygon([-1, -1], sq)).toBe(false)
  })
  it('distToSegment projects onto the segment', () => {
    const r = distToSegment([5, 3], [0, 0], [10, 0])
    expect(r.d).toBe(3)
    expect(r.at).toEqual([5, 0])
    expect(distToSegment([-4, 0], [0, 0], [10, 0]).d).toBe(4)
  })
  it('ellipse polygon lies on the boundary and contains its centre', () => {
    const e = { kind: 'ellipse' as const, cx: 0.5, cy: 0.5, a: 0.2, b: 0.1, angle: Math.PI / 6 }
    expect(pointInEllipse([0.5, 0.5], e)).toBe(true)
    expect(pointInEllipse([0.9, 0.9], e)).toBe(false)
    for (const p of ellipsePolygon(e, 16))
      expect(pointInEllipse(p, { ...e, a: e.a + 1e-9, b: e.b + 1e-9 })).toBe(true)
  })
})

describe('hit testing and dragging', () => {
  const rect = rectFromDrag([0.2, 0.2], [0.6, 0.6])
  it('finds corner, side, body and misses outside; corners win over sides', () => {
    const c = hitTestShape(rect, m, m.px(0.2) + 2, m.py(0.2) - 2)
    expect(c).toEqual({ part: 'corner', which: 'll' })
    expect(hitTestShape(rect, m, m.px(0.4), m.py(0.6))).toEqual({ part: 'side', which: 'n' })
    expect(hitTestShape(rect, m, m.px(0.4), m.py(0.4))).toEqual({ part: 'body' })
    expect(hitTestShape(rect, m, m.px(0.9), m.py(0.9))).toBeNull()
  })
  it('rect corner drag moves exactly two bounds and re-sorts on crossing', () => {
    const dragged = dragShape(rect, { part: 'corner', which: 'ur' }, [0.6, 0.6], [0.7, 0.5])
    expect(dragged).toEqual({ kind: 'rect', x: [0.2, 0.7], y: [0.2, 0.5] })
    const crossed = dragShape(rect, { part: 'side', which: 'e' }, [0.6, 0.4], [0.0, 0.4])
    expect(crossed).toMatchObject({ kind: 'rect', x: [0, 0.2] })
  })
  it('rect body drag translates; open ends stay open', () => {
    const q = quadShapes(0.5, 0.5)[1]
    if (!q) throw new Error('quad')
    const moved = dragShape(q, { part: 'body' }, [0.7, 0.7], [0.8, 0.6])
    const mv = moved as { x: [number, null]; y: [number, null] }
    expect(mv.x[0]).toBeCloseTo(0.6, 12)
    expect(mv.x[1]).toBeNull()
    expect(mv.y[0]).toBeCloseTo(0.4, 12)
    expect(mv.y[1]).toBeNull()
  })
  it('polygon: vertex hit, edge insert, vertex drag, removal keeps >= 3', () => {
    const poly = {
      kind: 'polygon' as const,
      points: [
        [0.1, 0.1],
        [0.5, 0.1],
        [0.3, 0.5],
      ] as Pt[],
    }
    expect(hitTestShape(poly, m, m.px(0.5) + 1, m.py(0.1))).toEqual({ part: 'vertex', index: 1 })
    expect(hitTestShape(poly, m, m.px(0.3), m.py(0.1) + 1)).toEqual({ part: 'edge', index: 0 })
    const inserted = insertVertex(poly, 0, [0.3, 0.05])
    expect(inserted.points).toHaveLength(4)
    expect(inserted.points[1]).toEqual([0.3, 0.05])
    const moved = dragShape(poly, { part: 'vertex', index: 2 }, [0.3, 0.5], [0.4, 0.6])
    expect(moved).toMatchObject({
      points: [
        [0.1, 0.1],
        [0.5, 0.1],
        [0.4, 0.6],
      ],
    })
    expect(removeVertex(poly, 0)).toBeNull()
    expect(removeVertex(inserted, 1)?.points).toHaveLength(3)
  })
  it('ellipse: axis handles resize along the rotated axis, rot handle sets the angle', () => {
    const e = ellipseFromDrag([0.2, 0.3], [0.6, 0.5])
    expect(e).toMatchObject({ cx: 0.4, cy: 0.4, angle: 0 })
    expect(e.a).toBeCloseTo(0.2, 12)
    expect(e.b).toBeCloseTo(0.1, 12)
    const grown = dragShape(e, { part: 'handle', which: 'a+' }, [0.6, 0.4], [0.8, 0.4])
    expect(grown).toMatchObject({ a: expect.closeTo(0.4, 9) })
    const rot = dragShape(e, { part: 'handle', which: 'rot' }, [0.6, 0.4], [0.4, 0.7])
    expect((rot as { angle: number }).angle).toBeCloseTo(Math.PI / 2, 9)
    expect(hitTestShape(e, m, m.px(0.4), m.py(0.4))).toEqual({ part: 'body' })
  })
  it('range gate: bounds and body', () => {
    const r = { kind: 'range' as const, x: [0.3, 0.6] as [number, number] }
    expect(hitTestShape(r, m, m.px(0.3) + 2, 100)).toEqual({ part: 'bound', which: 'lo' })
    expect(hitTestShape(r, m, m.px(0.45), 100)).toEqual({ part: 'body' })
    expect(dragShape(r, { part: 'bound', which: 'hi' }, [0.6, 0], [0.8, 0])).toEqual({
      kind: 'range',
      x: [0.3, 0.8],
    })
  })
})

describe('quadrants', () => {
  it('four open-ended rects partition the plane and report their split', () => {
    const qs = quadShapes(0.4, 0.6)
    expect(qs).toHaveLength(4)
    for (const q of qs) expect(quadSplit(q)).toEqual({ x: 0.4, y: 0.6 })
    expect(quadSplit(rectFromDrag([0, 0], [1, 1]))).toBeNull()
    expect(qs[0]).toMatchObject({ x: [null, 0.4], y: [0.6, null] }) // UL
    expect(qs[2]).toMatchObject({ x: [0.4, null], y: [null, 0.6] }) // LR
  })
  it('hit tests centre and arms', () => {
    const s = { x: 0.5, y: 0.5 }
    expect(hitTestQuad(s, m, m.px(0.5), m.py(0.5))).toBe('center')
    expect(hitTestQuad(s, m, m.px(0.5), m.py(0.9))).toBe('vline')
    expect(hitTestQuad(s, m, m.px(0.9), m.py(0.5))).toBe('hline')
    expect(hitTestQuad(s, m, m.px(0.9), m.py(0.9))).toBeNull()
  })
})

describe('re-expression', () => {
  it('converts rects and ellipses to polygons; open rects cannot', () => {
    expect(toPolygon(rectFromDrag([0, 0], [1, 1]))?.points).toHaveLength(4)
    expect(toPolygon(ellipseFromDrag([0, 0], [1, 1]))?.points).toHaveLength(48)
    expect(toPolygon(quadShapes(0.5, 0.5)[0] as never)).toBeNull()
  })
})

describe('magnetic selection', () => {
  const blobGrid = () => {
    const nx = 100
    const ny = 100
    const data = new Float32Array(nx * ny)
    for (const [cx, cy, s] of [
      [30, 30, 8],
      [75, 70, 6],
    ] as const)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++)
          data[y * nx + x] =
            (data[y * nx + x] ?? 0) + 100 * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * s * s))
    return { data, nx, ny, xr: [0, 100] as [number, number], yr: [0, 100] as [number, number] }
  }

  it('wraps the blob under the seed with ~64 vertices and excludes the other blob', () => {
    const poly = magneticPolygon(blobGrid(), [32, 28])
    expect(poly).not.toBeNull()
    const pts = poly?.points ?? []
    expect(pts.length).toBeGreaterThanOrEqual(40)
    expect(pts.length).toBeLessThanOrEqual(80)
    expect(pointInPolygon([30, 30], pts)).toBe(true)
    expect(pointInPolygon([75, 70], pts)).toBe(false)
    const xs = pts.map((p) => p[0])
    expect(Math.min(...xs)).toBeLessThan(22)
    expect(Math.max(...xs)).toBeLessThan(55)
  })

  it('returns null on empty data', () => {
    const g = blobGrid()
    g.data.fill(0)
    expect(magneticPolygon(g, [10, 10])).toBeNull()
  })

  it('bins points into a grid', () => {
    const g = gridFromPoints(new Float32Array([1, 1, 1, 1, 9, 9]), [0, 10], [0, 10], 10, 10)
    expect(g.data[1 * 10 + 1]).toBe(2)
    expect(g.data[9 * 10 + 9]).toBe(1)
  })
})

describe('scaleShape', () => {
  it('scales polygons about their centroid, ellipses by axes and finite rects about centre', () => {
    const sq: Shape = {
      kind: 'polygon',
      points: [
        [0, 0],
        [2, 0],
        [2, 2],
        [0, 2],
      ],
    }
    const big = scaleShape(sq, 2) as Extract<Shape, { kind: 'polygon' }>
    expect(big.points[0]).toEqual([-1, -1])
    expect(big.points[2]).toEqual([3, 3])
    expect(scaleShape({ kind: 'ellipse', cx: 0, cy: 0, a: 2, b: 1, angle: 0 }, 0.5)).toMatchObject({
      a: 1,
      b: 0.5,
    })
    expect(scaleShape({ kind: 'rect', x: [0, 4], y: [null, 2] }, 2)).toEqual({
      kind: 'rect',
      x: [-2, 6],
      y: [null, 2],
    })
  })
})

describe('point markers', () => {
  const rec = () => {
    const calls = { rect: [] as number[][], arc: [] as number[][] }
    return {
      calls,
      ctx: {
        fillStyle: '' as string,
        fillRect: (...a: number[]) => calls.rect.push(a),
        beginPath: () => {},
        moveTo: () => {},
        arc: (...a: number[]) => calls.arc.push(a),
        fill: () => {},
      },
    }
  }
  const img = () => {
    const a = new Uint8ClampedArray(2 * 2 * 4)
    a.set([10, 20, 30, 255], 0)
    a.set([200, 200, 0, 255], 12)
    return a
  }
  it('draws one marker per non-empty bin, circles or squares', () => {
    const c = rec()
    expect(drawDensityMarkers(c.ctx, img(), 2, 2, 20, 20, 'circle')).toBe(2)
    expect(c.calls.arc).toHaveLength(2)
    const s = rec()
    drawDensityMarkers(s.ctx, img(), 2, 2, 20, 20, 'square')
    expect(s.calls.rect).toHaveLength(2)
    expect(s.calls.arc).toHaveLength(0)
  })
  it('the size multiplier scales the marker', () => {
    const a = rec()
    const b = rec()
    drawDensityMarkers(a.ctx, img(), 2, 2, 20, 20, 'circle', 1)
    drawDensityMarkers(b.ctx, img(), 2, 2, 20, 20, 'circle', 2)
    expect((b.calls.arc[0] as number[])[2]).toBeCloseTo(
      ((a.calls.arc[0] as number[])[2] as number) * 2,
    )
  })
  it('point size changes the drawn radius, including sizes below one pixel', () => {
    const a = rec()
    const b = rec()
    drawPointMarkers(a.ctx, [5, 5], 'circle', 0.6)
    drawPointMarkers(b.ctx, [5, 5], 'circle', 3)
    expect((a.calls.arc[0] as number[])[2]).toBeCloseTo(0.3)
    expect((b.calls.arc[0] as number[])[2]).toBeCloseTo(1.5)
    const q = rec()
    drawPointMarkers(q.ctx, [5, 5], 'square', 2)
    expect(q.calls.rect[0]).toEqual([4, 4, 2, 2])
  })
  it('pseudocolour points: each event drawn with its bin colour, dense colours last', () => {
    const c = rec()
    const fills: string[] = []
    const ctx = {
      ...c.ctx,
      set fillStyle(v: string) {
        fills.push(v)
      },
      get fillStyle() {
        return fills.at(-1) ?? ''
      },
    }
    // 2x2 bins over a 20x20 area: top-left bin dark, bottom-right bin bright, others empty.
    const pts = [2, 2, 3, 3, 15, 15, 12, 2]
    expect(drawDensityPoints(ctx, pts, 20, 20, img(), 2, 2, 'circle', 4)).toBe(4)
    expect(c.calls.arc).toHaveLength(4)
    expect(c.calls.rect).toHaveLength(0)
    expect((c.calls.arc[0] as number[])[2]).toBeCloseTo(2)
    // the event in an empty bin takes the lowest colour; the bright colour is painted last
    expect(fills).toEqual(['rgb(10,20,30)', 'rgb(200,200,0)'])
  })
})
