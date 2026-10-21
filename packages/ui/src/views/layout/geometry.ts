/** Pure layout maths: snapping, alignment, distribution and z-order. Units are points. */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}
export interface Guide {
  axis: 'x' | 'y'
  pos: number
}
export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const GRID = 6
export const SNAP_THRESHOLD = 4
export const MIN_SIZE = 24

const near = (a: number, b: number, t: number) => Math.abs(a - b) <= t

/** Edges and centres other boxes (and the page) offer as snap targets. */
export function targets(others: Box[], page: { width: number; height: number }) {
  const xs: number[] = [0, page.width / 2, page.width]
  const ys: number[] = [0, page.height / 2, page.height]
  for (const o of others) {
    xs.push(o.x, o.x + o.w / 2, o.x + o.w)
    ys.push(o.y, o.y + o.h / 2, o.y + o.h)
  }
  return { xs, ys }
}

function bestOffset(
  candidates: number[],
  targetsList: number[],
  t: number,
): { d: number; at: number } | null {
  let best: { d: number; at: number } | null = null
  for (const c of candidates) {
    for (const g of targetsList) {
      if (!near(c, g, t)) continue
      const d = g - c
      if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, at: g }
    }
  }
  return best
}

/**
 * Move `box` by (dx, dy). Edges and centres snap to other items and the page within `threshold`;
 * otherwise the top-left snaps to the grid. `snap: false` (Shift held) moves freely.
 */
export function snapMove(
  box: Box,
  dx: number,
  dy: number,
  others: Box[],
  page: { width: number; height: number },
  opts: { snap: boolean; grid?: number; threshold?: number } = { snap: true },
): { x: number; y: number; guides: Guide[] } {
  let x = box.x + dx
  let y = box.y + dy
  const guides: Guide[] = []
  if (!opts.snap) return { x, y, guides }
  const t = opts.threshold ?? SNAP_THRESHOLD
  const grid = opts.grid ?? GRID
  const tg = targets(others, page)
  const bx = bestOffset([x, x + box.w / 2, x + box.w], tg.xs, t)
  const by = bestOffset([y, y + box.h / 2, y + box.h], tg.ys, t)
  if (bx) {
    x += bx.d
    guides.push({ axis: 'x', pos: bx.at })
  } else if (grid > 0) x = Math.round(x / grid) * grid
  if (by) {
    y += by.d
    guides.push({ axis: 'y', pos: by.at })
  } else if (grid > 0) y = Math.round(y / grid) * grid
  return { x, y, guides }
}

/** Resize from one handle. Moved edges snap like `snapMove`; the box never shrinks below `min`. */
export function snapResize(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  others: Box[],
  page: { width: number; height: number },
  opts: { snap: boolean; grid?: number; threshold?: number; min?: number } = { snap: true },
): { box: Box; guides: Guide[] } {
  const min = opts.min ?? MIN_SIZE
  let l = box.x
  let r = box.x + box.w
  let t = box.y
  let b = box.y + box.h
  if (handle.includes('w')) l += dx
  if (handle.includes('e')) r += dx
  if (handle.includes('n')) t += dy
  if (handle.includes('s')) b += dy
  const guides: Guide[] = []
  if (opts.snap) {
    const th = opts.threshold ?? SNAP_THRESHOLD
    const grid = opts.grid ?? GRID
    const tg = targets(others, page)
    const snapEdge = (v: number, list: number[], axis: 'x' | 'y') => {
      const best = bestOffset([v], list, th)
      if (best) {
        guides.push({ axis, pos: best.at })
        return v + best.d
      }
      return grid > 0 ? Math.round(v / grid) * grid : v
    }
    if (handle.includes('w')) l = snapEdge(l, tg.xs, 'x')
    if (handle.includes('e')) r = snapEdge(r, tg.xs, 'x')
    if (handle.includes('n')) t = snapEdge(t, tg.ys, 'y')
    if (handle.includes('s')) b = snapEdge(b, tg.ys, 'y')
  }
  if (r - l < min) {
    if (handle.includes('w')) l = r - min
    else r = l + min
  }
  if (b - t < min) {
    if (handle.includes('n')) t = b - min
    else b = t + min
  }
  return { box: { x: l, y: t, w: r - l, h: b - t }, guides }
}

export function bounds(boxes: Box[]): Box {
  if (boxes.length === 0) return { x: 0, y: 0, w: 0, h: 0 }
  const x0 = Math.min(...boxes.map((b) => b.x))
  const y0 = Math.min(...boxes.map((b) => b.y))
  const x1 = Math.max(...boxes.map((b) => b.x + b.w))
  const y1 = Math.max(...boxes.map((b) => b.y + b.h))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

/** New positions for items aligned to the selection's bounding box. Needs two or more items. */
export function align(
  items: { id: string; box: Box }[],
  mode: AlignMode,
): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {}
  if (items.length < 2) return out
  const bb = bounds(items.map((i) => i.box))
  for (const { id, box } of items) {
    let { x, y } = box
    if (mode === 'left') x = bb.x
    else if (mode === 'center') x = bb.x + (bb.w - box.w) / 2
    else if (mode === 'right') x = bb.x + bb.w - box.w
    else if (mode === 'top') y = bb.y
    else if (mode === 'middle') y = bb.y + (bb.h - box.h) / 2
    else y = bb.y + bb.h - box.h
    out[id] = { x, y }
  }
  return out
}

/** Equal gaps between three or more items along one axis; the outer two stay put. */
export function distribute(
  items: { id: string; box: Box }[],
  axis: 'h' | 'v',
): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {}
  if (items.length < 3) return out
  const sorted = [...items].sort((a, b) => (axis === 'h' ? a.box.x - b.box.x : a.box.y - b.box.y))
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  if (!first || !last) return out
  const size = (b: Box) => (axis === 'h' ? b.w : b.h)
  const start = axis === 'h' ? first.box.x : first.box.y
  const end = axis === 'h' ? last.box.x + last.box.w : last.box.y + last.box.h
  const total = sorted.reduce((s, i) => s + size(i.box), 0)
  const gap = (end - start - total) / (sorted.length - 1)
  let pos = start
  for (const { id, box } of sorted) {
    out[id] = axis === 'h' ? { x: pos, y: box.y } : { x: box.x, y: pos }
    pos += size(box) + gap
  }
  return out
}

export type ZMove = 'front' | 'forward' | 'backward' | 'back'

/** Reorder items (array order is paint order, last on top) keeping the relative order of the moved set. */
export function reorder<T extends { id: string }>(items: T[], ids: string[], move: ZMove): T[] {
  const set = new Set(ids)
  const moved = items.filter((i) => set.has(i.id))
  const rest = items.filter((i) => !set.has(i.id))
  if (moved.length === 0) return items
  if (move === 'front') return [...rest, ...moved]
  if (move === 'back') return [...moved, ...rest]
  const out = [...items]
  if (move === 'forward') {
    for (let i = out.length - 2; i >= 0; i--) {
      const a = out[i] as T
      const b = out[i + 1] as T
      if (set.has(a.id) && !set.has(b.id)) {
        out[i] = b
        out[i + 1] = a
      }
    }
  } else {
    for (let i = 1; i < out.length; i++) {
      const a = out[i - 1] as T
      const b = out[i] as T
      if (!set.has(a.id) && set.has(b.id)) {
        out[i - 1] = b
        out[i] = a
      }
    }
  }
  return out
}

export const clampToPage = (b: Box, page: { width: number; height: number }): Box => ({
  ...b,
  x: Math.min(Math.max(0, b.x), Math.max(0, page.width - b.w)),
  y: Math.min(Math.max(0, b.y), Math.max(0, page.height - b.h)),
})

/**
 * First top-left spot (scanning rows left to right on a 12pt step) where a w by h box fits without
 * overlapping anything: first from the row of the lowest item down (new items go after the
 * content), then anywhere. Null when the page has no room.
 */
export function freeSlot(
  boxes: Box[],
  w: number,
  h: number,
  page: { width: number; height: number },
  margin = 36,
  step = 12,
): { x: number; y: number } | null {
  const hit = (x: number, y: number) =>
    boxes.some((b) => x < b.x + b.w + 6 && x + w + 6 > b.x && y < b.y + b.h + 6 && y + h + 6 > b.y)
  const scan = (y0: number) => {
    for (let y = y0; y + h <= page.height - margin / 2; y += step) {
      for (let x = margin; x + w <= page.width - margin / 2; x += step) {
        if (!hit(x, y)) return { x, y }
      }
    }
    return null
  }
  const lastTop = Math.max(margin, ...boxes.map((b) => b.y))
  return (lastTop > margin ? scan(lastTop) : null) ?? scan(margin)
}

/** `freeSlot`, falling back to a cascade (visible and selectable) when the page is full. */
export function findFreeSlot(
  boxes: Box[],
  w: number,
  h: number,
  page: { width: number; height: number },
  margin = 36,
  step = 12,
): { x: number; y: number } {
  const slot = freeSlot(boxes, w, h, page, margin, step)
  if (slot) return slot
  const n = boxes.length
  return { x: margin + (n % 8) * 14, y: margin + (n % 8) * 14 }
}

/**
 * Tile boxes (in the order given) into the grid over `area` that makes them largest at the
 * w:h `aspect`. Returns the new box of each id.
 */
export function gridArrange(
  ids: string[],
  area: Box,
  aspect: { w: number; h: number },
  gap = 12,
): Record<string, Box> {
  const n = ids.length
  const out: Record<string, Box> = {}
  if (n === 0) return out
  let best = { cols: 1, scale: 0 }
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols)
    const cw = (area.w - gap * (cols - 1)) / cols
    const ch = (area.h - gap * (rows - 1)) / rows
    const scale = Math.min(cw / aspect.w, ch / aspect.h)
    if (scale > best.scale) best = { cols, scale }
  }
  const { cols } = best
  const rows = Math.ceil(n / cols)
  const cw = (area.w - gap * (cols - 1)) / cols
  const ch = (area.h - gap * (rows - 1)) / rows
  const w = Math.max(MIN_SIZE, Math.floor(aspect.w * best.scale))
  const h = Math.max(MIN_SIZE, Math.floor(aspect.h * best.scale))
  ids.forEach((id, i) => {
    const c = i % cols
    const r = Math.floor(i / cols)
    out[id] = {
      x: Math.round(area.x + c * (cw + gap)),
      y: Math.round(area.y + r * (ch + gap)),
      w,
      h,
    }
  })
  return out
}
