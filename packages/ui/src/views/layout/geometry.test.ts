import { describe, expect, it } from 'vitest'
import {
  align,
  bounds,
  distribute,
  findFreeSlot,
  freeSlot,
  gridArrange,
  groupMin,
  reorder,
  scaleBoxes,
  snapMove,
  snapResize,
} from './geometry'

const page = { width: 800, height: 600 }
const box = (x: number, y: number, w = 100, h = 80) => ({ x, y, w, h })

describe('snapMove', () => {
  it('snaps an edge to a neighbour and reports the guide', () => {
    const r = snapMove(box(0, 0), 197, 3, [box(300, 100, 50, 50)], page, { snap: true, grid: 0 })
    expect(r.x).toBe(200) // right edge (297) -> 300
    expect(r.guides).toContainEqual({ axis: 'x', pos: 300 })
  })
  it('snaps to the grid when nothing is near', () => {
    const r = snapMove(box(10, 10), 7, 8, [], page, { snap: true, grid: 6 })
    expect(r.x % 6).toBe(0)
    expect(r.y % 6).toBe(0)
  })
  it('moves freely with snapping off', () => {
    const r = snapMove(box(10, 10), 7.3, 8.1, [box(17, 18)], page, { snap: false })
    expect(r.x).toBeCloseTo(17.3)
    expect(r.guides).toHaveLength(0)
  })
  it('centres on the page', () => {
    const r = snapMove(box(0, 0, 100, 80), 351, 0, [], page, { snap: true, grid: 0 })
    expect(r.x).toBe(350)
  })
})

describe('snapping at any zoom', () => {
  // 6 screen px: 12 pt at zoom 0.5, 6 pt at 1, 3 pt at 2.
  const other = [box(300, 300, 200, 200)]
  for (const [zoom, near, far] of [
    [0.5, 11, 13],
    [1, 5.5, 7],
    [2, 2.5, 4],
  ] as const) {
    it(`snaps within 6 screen pixels at zoom ${zoom}`, () => {
      // Left edge lands `near` / `far` points right of the neighbour's left edge (300).
      const a = snapMove(box(100, 100, 60, 60), 200 + near, 0, other, page, { snap: true, zoom })
      expect(a.x).toBe(300)
      expect(a.guides).toContainEqual({ axis: 'x', pos: 300 })
      const b = snapMove(box(100, 100, 60, 60), 200 + far, 0, other, page, { snap: true, zoom })
      expect(b.x).toBe(Math.round(300 + far))
      expect(b.guides.filter((g) => g.axis === 'x')).toHaveLength(0)
    })
    it(`resize snaps within 6 screen pixels at zoom ${zoom}`, () => {
      const a = snapResize(box(100, 100, 60, 60), 'e', 140 + near, 0, other, page, {
        snap: true,
        zoom,
      })
      expect(a.box.x + a.box.w).toBe(300)
      const b = snapResize(box(100, 100, 60, 60), 'e', 140 + far, 0, other, page, {
        snap: true,
        zoom,
      })
      expect(b.box.x + b.box.w).toBe(Math.round(300 + far))
    })
  }
  it('snaps to the page margins and reports every guide it sits on', () => {
    const r = snapMove(box(100, 100), -61, 0, [box(36, 400, 40, 40)], page, { snap: true })
    expect(r.x).toBe(36)
    expect(r.guides.filter((g) => g.axis === 'x').map((g) => g.pos)).toEqual([36])
  })
  it('snaps a selection by its bounding box: right edge to a neighbour', () => {
    // Selection bounds 0..250 wide; its right edge (250 + 47) snaps to 300.
    const r = snapMove(box(0, 0, 250, 100), 47, 0, [box(300, 300, 40, 40)], page, {
      snap: true,
    })
    expect(r.x + 250).toBe(300)
  })
  it('equal spacing: centred between neighbours and one gap after a pair', () => {
    const row = [box(100, 100, 50, 50), box(400, 100, 50, 50)]
    // Centred between 150 and 400 for a 50 wide box: x = 250.
    const c = snapMove(box(0, 100, 50, 50), 247, 0, row, page, { snap: true })
    expect(c.x).toBe(250)
    expect(c.gaps[0]?.gaps).toEqual([
      [150, 250],
      [300, 400],
    ])
    // After the pair (gap 250): x = 450 + 250 = 700.
    const a = snapMove(box(0, 100, 50, 50), 703, 0, row, page, { snap: true, grid: 0 })
    expect(a.x).toBe(700)
    expect(a.gaps).toHaveLength(1)
  })
  it('alignment wins over equal spacing at the same distance', () => {
    const r = snapMove(
      box(0, 100, 50, 50),
      252,
      0,
      [box(100, 100, 50, 50), box(400, 100, 50, 50), box(254, 300, 50, 50)],
      page,
      { snap: true },
    )
    expect(r.x).toBe(254)
  })
})

describe('group resize', () => {
  it('keeps the aspect from a corner about the opposite corner', () => {
    const r = snapResize(box(100, 100, 200, 100), 'se', 200, 10, [], page, {
      snap: false,
      keepAspect: true,
    })
    expect(r.box).toEqual({ x: 100, y: 100, w: 400, h: 200 })
  })
  it('scales every box with the group, about the opposite handle', () => {
    const boxes = { a: box(100, 100, 100, 100), b: box(250, 100, 50, 200) }
    const from = bounds(Object.values(boxes))
    const to = { x: 100, y: 100, w: from.w * 2, h: from.h }
    const out = scaleBoxes(boxes, from, to)
    expect(out.a).toEqual({ x: 100, y: 100, w: 200, h: 100 })
    expect(out.b).toEqual({ x: 400, y: 100, w: 100, h: 200 })
  })
  it('never makes an item smaller than the minimum', () => {
    const items = [box(0, 0, 100, 100), box(200, 0, 48, 48)]
    const bb = bounds(items)
    const { minW, minH } = groupMin(items, bb)
    expect(minW).toBeCloseTo((24 * bb.w) / 48)
    expect(minH).toBeCloseTo((24 * bb.h) / 48)
  })
})

describe('snapResize', () => {
  it('grows from the east handle and snaps to a neighbour', () => {
    const r = snapResize(box(100, 100), 'e', 98, 0, [box(300, 0, 10, 10)], page, {
      snap: true,
      grid: 0,
    })
    expect(r.box.w).toBe(200)
  })
  it('never shrinks below the minimum and keeps the opposite edge', () => {
    const r = snapResize(box(100, 100), 'w', 500, 0, [], page, { snap: false, min: 30 })
    expect(r.box.w).toBe(30)
    expect(r.box.x + r.box.w).toBe(200)
  })
})

describe('align and distribute', () => {
  const items = [
    { id: 'a', box: box(10, 10, 50, 50) },
    { id: 'b', box: box(100, 40, 80, 20) },
    { id: 'c', box: box(300, 5, 20, 90) },
  ]
  it('aligns left and middle', () => {
    expect(align(items, 'left').c?.x).toBe(10)
    const mid = align(items, 'middle')
    const bb = bounds(items.map((i) => i.box))
    expect(mid.b?.y).toBe(bb.y + (bb.h - 20) / 2)
  })
  it('distributes equal gaps and keeps the outer items', () => {
    const r = distribute(items, 'h')
    expect(r.a?.x).toBe(10)
    expect(r.c?.x).toBe(300)
    const gapAB = (r.b?.x ?? 0) - (10 + 50)
    const gapBC = 300 - ((r.b?.x ?? 0) + 80)
    expect(gapAB).toBeCloseTo(gapBC)
  })
  it('needs enough items', () => {
    expect(align(items.slice(0, 1), 'left')).toEqual({})
    expect(distribute(items.slice(0, 2), 'h')).toEqual({})
  })
})

describe('reorder', () => {
  const list = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  const ids = (l: { id: string }[]) => l.map((i) => i.id).join('')
  it('front and back', () => {
    expect(ids(reorder(list, ['b'], 'front'))).toBe('acdb')
    expect(ids(reorder(list, ['c'], 'back'))).toBe('cabd')
  })
  it('one step at a time, even for a set', () => {
    expect(ids(reorder(list, ['b'], 'forward'))).toBe('acbd')
    expect(ids(reorder(list, ['c'], 'backward'))).toBe('acbd')
    expect(ids(reorder(list, ['b', 'c'], 'forward'))).toBe('adbc')
    expect(ids(reorder(list, ['d'], 'forward'))).toBe('abcd')
  })
})

describe('findFreeSlot', () => {
  it('starts at the margin on an empty page', () => {
    expect(findFreeSlot([], 200, 100, page)).toEqual({ x: 36, y: 36 })
  })
  it('places the next item beside, not over, existing ones', () => {
    const first = { x: 36, y: 36, w: 280, h: 240 }
    const p = findFreeSlot([first], 280, 240, page)
    const overlaps =
      p.x < first.x + first.w &&
      p.x + 280 > first.x &&
      p.y < first.y + first.h &&
      p.y + 240 > first.y
    expect(overlaps).toBe(false)
    expect(p.x + 280).toBeLessThanOrEqual(page.width)
  })
  it('falls back to a cascade when the page is full', () => {
    const full = { x: 0, y: 0, w: page.width, h: page.height }
    expect(findFreeSlot([full], 100, 100, page).x).toBeGreaterThanOrEqual(36)
  })
})

describe('placing new items', () => {
  it('goes after the content, not into a hole above it', () => {
    const low = { x: 400, y: 300, w: 100, h: 80 }
    const p = freeSlot([low], 100, 80, page)
    expect(p?.y).toBeGreaterThanOrEqual(300)
  })
  it('reports a full page', () => {
    expect(freeSlot([{ x: 0, y: 0, w: page.width, h: page.height }], 100, 100, page)).toBeNull()
  })
  it('tiles items into a grid that fits the area without overlaps', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const area = { x: 36, y: 36, w: 728, h: 528 }
    const r = gridArrange(ids, area, { w: 220, h: 200 })
    const boxes = ids.map((id) => r[id] as { x: number; y: number; w: number; h: number })
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(area.x)
      expect(b.y + b.h).toBeLessThanOrEqual(area.y + area.h + 1)
      expect(b.x + b.w).toBeLessThanOrEqual(area.x + area.w + 1)
    }
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y).toBe(false)
  })
})

describe('turned boxes', () => {
  it('encloses a quarter-turned box and leaves an unturned one alone', async () => {
    const { rotatedBounds, resizeRotated } = await import('./geometry')
    expect(rotatedBounds({ x: 10, y: 20, w: 100, h: 40 })).toEqual({ x: 10, y: 20, w: 100, h: 40 })
    const b = rotatedBounds({ x: 10, y: 20, w: 100, h: 40, rotation: 90 })
    expect(b.w).toBeCloseTo(40)
    expect(b.h).toBeCloseTo(100)
    expect(b.x + b.w / 2).toBeCloseTo(60)
    expect(b.y + b.h / 2).toBeCloseTo(40)
    // pulling the east handle of a box turned 90° moves along the page's y axis and keeps the west side put
    const box = { x: 0, y: 0, w: 100, h: 40 }
    const r = resizeRotated(box, 90, 'e', 0, 30, 24)
    expect(r.w).toBeCloseTo(130)
    expect(r.h).toBeCloseTo(40)
    // west side, a point at local (-50, 0) from the centre, turned 90°: page (50, 20 - 50)
    const west = (q: { x: number; y: number; w: number; h: number }) => ({
      x: q.x + q.w / 2 + 0,
      y: q.y + q.h / 2 - q.w / 2,
    })
    expect(west(r).x).toBeCloseTo(west(box).x)
    expect(west(r).y).toBeCloseTo(west(box).y)
  })
})
