import { describe, expect, it } from 'vitest'
import {
  align,
  bounds,
  distribute,
  findFreeSlot,
  freeSlot,
  gridArrange,
  reorder,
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
