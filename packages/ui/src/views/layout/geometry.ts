/** Pure layout maths: snapping, alignment, distribution and z-order. Units are points. */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}
/** Alignment line across the page at `pos` (an x for axis 'x'). */
export interface Guide {
  axis: 'x' | 'y'
  pos: number
}
/** Equal-spacing marker: equal gaps along `axis`, each [from, to], drawn at cross position `at`. */
export interface GapGuide {
  axis: 'x' | 'y'
  gaps: [number, number][]
  at: number
}
export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

/** Positions round to whole points when nothing is near. */
export const GRID = 1
/** Snap distance in screen pixels: the same feel at every zoom. */
export const SNAP_PX = 6
/** Page margin offered as a snap target (and used by auto placement). */
export const PAGE_MARGIN = 36
export const MIN_SIZE = 24

export interface SnapOpts {
  snap: boolean
  /** Page zoom (screen pixels per point); converts `px` into points. */
  zoom?: number
  /** Snap distance in screen pixels (default `SNAP_PX`). */
  px?: number
  /** Snap distance in points; overrides `px` / `zoom`. */
  threshold?: number
  grid?: number
  margin?: number
}

const thresholdOf = (o: SnapOpts) => o.threshold ?? (o.px ?? SNAP_PX) / (o.zoom || 1)
const roundTo = (v: number, grid: number) => (grid > 0 ? Math.round(v / grid) * grid : v)

/** Edges and centres other boxes, the page and its margins offer as snap targets. */
export function targets(
  others: Box[],
  page: { width: number; height: number },
  margin = PAGE_MARGIN,
) {
  const xs: number[] = [0, page.width / 2, page.width]
  const ys: number[] = [0, page.height / 2, page.height]
  if (margin > 0 && page.width > margin * 4) xs.push(margin, page.width - margin)
  if (margin > 0 && page.height > margin * 4) ys.push(margin, page.height - margin)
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
      const d = g - c
      if (Math.abs(d) > t) continue
      if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, at: g }
    }
  }
  return best
}

/** Every target some candidate sits on (after snapping): all the guides worth drawing. */
const onTargets = (candidates: number[], list: number[]) => [
  ...new Set(list.filter((g) => candidates.some((c) => Math.abs(c - g) < 0.5))),
]

interface GapCandidate {
  /** Start (x or y) of the moving box that makes the gaps equal. */
  pos: number
  gaps: [number, number][]
}

/**
 * Positions along one axis where the moving box would sit at equal spacing with the items in its
 * row (or column): centred between its neighbours, or one gap after (before) a neighbouring pair.
 */
function gapCandidates(box: Box, start: number, others: Box[], axis: 'x' | 'y'): GapCandidate[] {
  const a0 = (b: Box) => (axis === 'x' ? b.x : b.y)
  const len = (b: Box) => (axis === 'x' ? b.w : b.h)
  const a1 = (b: Box) => a0(b) + len(b)
  const c0 = (b: Box) => (axis === 'x' ? b.y : b.x)
  const c1 = (b: Box) => c0(b) + (axis === 'x' ? b.h : b.w)
  const size = len(box)
  const mid = start + size / 2
  const row = others.filter((o) => c0(o) < c1(box) && c1(o) > c0(box))
  const before = row.filter((o) => a1(o) <= mid).sort((p, q) => a1(q) - a1(p))
  const after = row.filter((o) => a0(o) >= mid).sort((p, q) => a0(p) - a0(q))
  const out: GapCandidate[] = []
  const l1 = before[0]
  const r1 = after[0]
  if (l1 && r1 && a0(r1) - a1(l1) >= size) {
    const pos = (a1(l1) + a0(r1) - size) / 2
    out.push({
      pos,
      gaps: [
        [a1(l1), pos],
        [pos + size, a0(r1)],
      ],
    })
  }
  const l2 = l1 && before.find((o) => a1(o) <= a0(l1))
  if (l1 && l2) {
    const g = a0(l1) - a1(l2)
    out.push({
      pos: a1(l1) + g,
      gaps: [
        [a1(l2), a0(l1)],
        [a1(l1), a1(l1) + g],
      ],
    })
  }
  const r2 = r1 && after.find((o) => a0(o) >= a1(r1))
  if (r1 && r2) {
    const g = a0(r2) - a1(r1)
    const pos = a0(r1) - g - size
    out.push({
      pos,
      gaps: [
        [pos + size, a0(r1)],
        [a1(r1), a0(r2)],
      ],
    })
  }
  return out
}

/** Snap one axis of a moving box: alignment with targets, else equal spacing, else the grid. */
function snapAxis(
  start: number,
  size: number,
  list: number[],
  gaps: GapCandidate[],
  t: number,
): { d: number; lines: number[]; gaps: [number, number][] | null } | null {
  const edge = bestOffset([start, start + size / 2, start + size], list, t)
  let gap: GapCandidate | null = null
  for (const c of gaps) {
    const d = c.pos - start
    if (Math.abs(d) <= t && (!gap || Math.abs(d) < Math.abs(gap.pos - start))) gap = c
  }
  if (!edge && !gap) return null
  // Alignment wins ties: it is what people reach for most.
  const useGap = gap && (!edge || Math.abs(gap.pos - start) < Math.abs(edge.d) - 0.01)
  const d = useGap && gap ? gap.pos - start : (edge?.d ?? 0)
  const s = start + d
  return {
    d,
    lines: onTargets([s, s + size / 2, s + size], list),
    gaps: useGap && gap ? gap.gaps : null,
  }
}

/**
 * Move `box` (one item, or the bounding box of the selection) by (dx, dy). Its edges and centre
 * snap to other items, the page edges, margins and centre, and to equal spacing with neighbours,
 * within `SNAP_PX` screen pixels at any zoom; otherwise it lands on whole points. `snap: false`
 * (Alt or Shift held) moves freely.
 */
export function snapMove(
  box: Box,
  dx: number,
  dy: number,
  others: Box[],
  page: { width: number; height: number },
  opts: SnapOpts = { snap: true },
): { x: number; y: number; guides: Guide[]; gaps: GapGuide[] } {
  let x = box.x + dx
  let y = box.y + dy
  const guides: Guide[] = []
  const gapGuides: GapGuide[] = []
  if (!opts.snap) return { x, y, guides, gaps: gapGuides }
  const t = thresholdOf(opts)
  const grid = opts.grid ?? GRID
  const tg = targets(others, page, opts.margin)
  const raw = { ...box, x, y }
  const sx = snapAxis(x, box.w, tg.xs, gapCandidates(raw, x, others, 'x'), t)
  const sy = snapAxis(y, box.h, tg.ys, gapCandidates(raw, y, others, 'y'), t)
  x = sx ? x + sx.d : roundTo(x, grid)
  y = sy ? y + sy.d : roundTo(y, grid)
  for (const pos of sx?.lines ?? []) guides.push({ axis: 'x', pos })
  for (const pos of sy?.lines ?? []) guides.push({ axis: 'y', pos })
  if (sx?.gaps) gapGuides.push({ axis: 'x', gaps: sx.gaps, at: y + box.h / 2 })
  if (sy?.gaps) gapGuides.push({ axis: 'y', gaps: sy.gaps, at: x + box.w / 2 })
  return { x, y, guides, gaps: gapGuides }
}

/**
 * Resize from one handle. Moved edges snap like `snapMove` (alignment only); the box never shrinks
 * below `minW` x `minH` (default `min`). `keepAspect` scales both sides together: from a corner
 * about the opposite corner, from a side about the middle of the other axis.
 */
export function snapResize(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  others: Box[],
  page: { width: number; height: number },
  opts: SnapOpts & { min?: number; minW?: number; minH?: number; keepAspect?: boolean } = {
    snap: true,
  },
): { box: Box; guides: Guide[] } {
  const minW = opts.minW ?? opts.min ?? MIN_SIZE
  const minH = opts.minH ?? opts.min ?? MIN_SIZE
  const W = handle.includes('w')
  const E = handle.includes('e')
  const N = handle.includes('n')
  const S = handle.includes('s')
  let l = box.x + (W ? dx : 0)
  let r = box.x + box.w + (E ? dx : 0)
  let t = box.y + (N ? dy : 0)
  let b = box.y + box.h + (S ? dy : 0)
  const tg = targets(others, page, opts.margin)
  if (opts.snap) {
    const th = thresholdOf(opts)
    const grid = opts.grid ?? GRID
    const snapEdge = (v: number, list: number[]) => {
      const best = bestOffset([v], list, th)
      return best ? v + best.d : roundTo(v, grid)
    }
    if (W) l = snapEdge(l, tg.xs)
    if (E) r = snapEdge(r, tg.xs)
    if (N) t = snapEdge(t, tg.ys)
    if (S) b = snapEdge(b, tg.ys)
  }
  if (r - l < minW) {
    if (W) l = r - minW
    else r = l + minW
  }
  if (b - t < minH) {
    if (N) t = b - minH
    else b = t + minH
  }
  if (opts.keepAspect && box.w > 0 && box.h > 0) {
    const sx = (r - l) / box.w
    const sy = (b - t) / box.h
    const corner = (W || E) && (N || S)
    let s = corner ? (Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy) : W || E ? sx : sy
    s = Math.max(s, minW / box.w, minH / box.h)
    const w = box.w * s
    const h = box.h * s
    if (W || E) {
      if (W) l = r - w
      else r = l + w
    } else {
      const cx = box.x + box.w / 2
      l = cx - w / 2
      r = cx + w / 2
    }
    if (N || S) {
      if (N) t = b - h
      else b = t + h
    } else {
      const cy = box.y + box.h / 2
      t = cy - h / 2
      b = cy + h / 2
    }
  }
  const guides: Guide[] = []
  if (opts.snap) {
    for (const pos of onTargets([...(W ? [l] : []), ...(E ? [r] : [])], tg.xs))
      guides.push({ axis: 'x', pos })
    for (const pos of onTargets([...(N ? [t] : []), ...(S ? [b] : [])], tg.ys))
      guides.push({ axis: 'y', pos })
  }
  return { box: { x: l, y: t, w: r - l, h: b - t }, guides }
}

/** Boxes scaled with their bounding box `from` onto `to` (group resize). */
export function scaleBoxes(boxes: Record<string, Box>, from: Box, to: Box): Record<string, Box> {
  const sx = from.w > 0 ? to.w / from.w : 1
  const sy = from.h > 0 ? to.h / from.h : 1
  const r2 = (v: number) => Math.round(v * 100) / 100
  const out: Record<string, Box> = {}
  for (const [id, b] of Object.entries(boxes))
    out[id] = {
      x: r2(to.x + (b.x - from.x) * sx),
      y: r2(to.y + (b.y - from.y) * sy),
      w: r2(b.w * sx),
      h: r2(b.h * sy),
    }
  return out
}

/** Smallest group size that keeps every item at least `MIN_SIZE` (or its own size, if smaller). */
export function groupMin(boxes: Box[], bb: Box): { minW: number; minH: number } {
  let minW = 1
  let minH = 1
  for (const b of boxes) {
    if (b.w > 0) minW = Math.max(minW, (Math.min(MIN_SIZE, b.w) * bb.w) / b.w)
    if (b.h > 0) minH = Math.max(minH, (Math.min(MIN_SIZE, b.h) * bb.h) / b.h)
  }
  return { minW, minH }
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

/** The box that encloses an item turned by its `rotation` about its centre. */
export function rotatedBounds(it: Box & { rotation?: number | undefined }): Box {
  const r = ((it.rotation ?? 0) * Math.PI) / 180
  if (r === 0) return { x: it.x, y: it.y, w: it.w, h: it.h }
  const c = Math.abs(Math.cos(r))
  const s = Math.abs(Math.sin(r))
  const w = it.w * c + it.h * s
  const h = it.w * s + it.h * c
  return { x: it.x + it.w / 2 - w / 2, y: it.y + it.h / 2 - h / 2, w, h }
}

/** Degrees clockwise to the pointer from the centre of a box (0 = straight up), for the turn handle. */
export function angleToward(box: Box, px: number, py: number): number {
  const a = (Math.atan2(py - (box.y + box.h / 2), px - (box.x + box.w / 2)) * 180) / Math.PI + 90
  return ((a % 360) + 360) % 360
}

/**
 * Resize a turned box by dragging a handle: the pointer's movement `(dx, dy)` (page points) is read
 * in the box's own turned axes, and the side opposite the handle stays where it is on the page.
 */
export function resizeRotated(
  box: Box,
  rotation: number,
  handle: Handle,
  dx: number,
  dy: number,
  min = MIN_SIZE,
  keepAspect = false,
): Box {
  const r = (rotation * Math.PI) / 180
  const cos = Math.cos(r)
  const sin = Math.sin(r)
  // pointer movement in the box's own axes
  const lx = dx * cos + dy * sin
  const ly = -dx * sin + dy * cos
  const sx = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const sy = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
  let w = sx ? Math.max(min, box.w + sx * lx) : box.w
  let h = sy ? Math.max(min, box.h + sy * ly) : box.h
  if (keepAspect && sx && sy) {
    const k = Math.max(w / box.w, h / box.h)
    w = Math.max(min, box.w * k)
    h = Math.max(min, box.h * k)
  }
  // the fixed side, in the old and new box, relative to the centre
  const ax = (-sx * box.w) / 2
  const ay = (-sy * box.h) / 2
  const bx = (-sx * w) / 2
  const by = (-sy * h) / 2
  const cx = box.x + box.w / 2 + (ax * cos - ay * sin) - (bx * cos - by * sin)
  const cy = box.y + box.h / 2 + (ax * sin + ay * cos) - (bx * sin + by * cos)
  return { x: cx - w / 2, y: cy - h / 2, w, h }
}
