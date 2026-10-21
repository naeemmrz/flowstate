import {
  distToSegment,
  dragShape,
  ellipseFromDrag,
  ellipseHandles,
  ellipsePolygon,
  type Hit,
  hitTestQuad,
  hitTestShape,
  insertVertex,
  labelAnchor,
  type Mapper,
  nudgeLabels,
  type Pt,
  type QuadPart,
  quadSplit,
  rangeFromDrag,
  rectFromDrag,
  removeVertex,
  resolveRect,
} from '@flowstate/plot-engine'
import type { Shape } from '@flowstate/schemas'
import type { GateDoc } from '@flowstate/state'
import { useAtom } from 'jotai'
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as RME,
  type PointerEvent as RP,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { type GateTool, labelOffsetsAtom } from './atoms'
import {
  clampBodyDrag,
  clampToView,
  closeSides,
  fmtPct,
  intoViewOffset,
  NAME_MAX,
  openAtEdges,
  outsideView,
  sidesOfHit,
  viewIncluding,
} from './lib'

const MIN_DRAG_PX = 5
/** Pick radius (px) of a handle pinned to the plot border. */
const PIN_TOL = 9

/** A draggable handle of the selected gate: where it is (px) and the scale-space point it moves. */
interface GateHandle {
  key: string
  hit: Hit
  at: Pt
  /** Scale-space position of the handle (null: the ellipse rotation handle, which follows the pointer). */
  val: Pt | null
  round: boolean
  /** Handle of an open (infinite) side, sitting on the plot frame. */
  open?: boolean
}

const sameHit = (a: Hit, b: Hit) => JSON.stringify(a) === JSON.stringify(b)

type Gesture =
  /** `anchor`: scale-space position of the grabbed handle, so the drag can be clamped near the plot. */
  | {
      kind: 'move'
      gateId: string
      hit: Hit
      start: Shape
      from: Pt
      anchor: Pt | null
      key: string
    }
  | {
      kind: 'quad'
      ids: string[]
      part: QuadPart
      start: { x: number; y: number }
      from: Pt
      key: string
    }
  | { kind: 'draw'; tool: 'rect' | 'ellipse' | 'range'; p0: Pt }
  | { kind: 'label'; gateId: string; start: [number, number]; fromPx: Pt }
  /** Magnetic and quadrant gates are made on release, so the name box opened after it keeps focus. */
  | { kind: 'click'; tool: 'magnetic' | 'quadrant'; at: Pt }

export interface GateLayerProps {
  m: Mapper
  /** Histogram plots have no y axis: only range gates apply. */
  histogram: boolean
  gates: GateDoc[]
  tailored: ReadonlySet<string>
  counts: Record<string, number> | undefined
  total: number | undefined
  parentCount: number | undefined
  tool: GateTool
  selectedId: string | null
  renamingId: string | null
  host: HTMLElement | null
  onSelect: (id: string | null) => void
  onDrill: (id: string) => void
  onCreate: (shape: Shape, sticky: boolean) => void
  onCreateQuad: (x: number, y: number, sticky: boolean) => void
  onEdit: (updates: { id: string; shape: Shape }[], key: string) => void
  onStartRename: (id: string) => void
  /** `null` cancels. */
  onRename: (id: string, name: string | null) => void
  onCancelTool: () => void
  /** Right-click on a gate (or empty plot area: `null`). */
  onContextMenu: (id: string | null, clientX: number, clientY: number) => void
  /** Polygon that wraps the population around a scale-space point, or `null` when there is none. */
  magnetic: (at: Pt) => Extract<Shape, { kind: 'polygon' }> | null
  /** Change the plot's visible window (to reveal a gate outside it); y is null on histograms. */
  onShowRange?: (x: [number, number], y: [number, number] | null) => void
  /** Test id of the hit area (only the active plot of a grid uses the default). */
  testId?: string
  /** Accessible name of the focusable plot surface, e.g. "Plot: FSC-A vs SSC-A". */
  label?: string
}

const at = <T,>(a: readonly T[], i: number): T => a[i] as T

export function GateLayer(props: GateLayerProps) {
  const { m, gates, tool, selectedId, host } = props
  const P = useRef(props)
  P.current = props
  const rectRef = useRef<SVGRectElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const latest = useRef<{ updates: { id: string; shape: Shape }[]; key: string } | null>(null)
  const raf = useRef(0)
  const [draw, setDraw] = useState<{ tool: 'rect' | 'ellipse' | 'range'; p0: Pt; p1: Pt } | null>(
    null,
  )
  const [poly, setPoly] = useState<{ pts: Pt[]; hover: Pt | null }>({ pts: [], hover: null })
  const [offsets, setOffsets] = useAtom(labelOffsetsAtom)
  const [hoverCursor, setHoverCursor] = useState('default')
  const [magnet, setMagnet] = useState<Extract<Shape, { kind: 'polygon' }> | null>(null)
  const magnetRaf = useRef(0)
  const clipId = `fs-gclip-${useId().replace(/[^\w-]/g, '')}`

  const { onEdit } = props
  const flush = () => {
    raf.current = 0
    const l = latest.current
    latest.current = null
    if (l) onEdit(l.updates, l.key)
  }
  const schedule = (updates: { id: string; shape: Shape }[], key: string) => {
    latest.current = { updates, key }
    if (!raf.current) raf.current = requestAnimationFrame(flush)
  }
  useEffect(
    () => () => {
      if (raf.current) cancelAnimationFrame(raf.current)
      cancelAnimationFrame(magnetRaf.current)
    },
    [],
  )

  // Leaving the polygon tool (or pressing Esc) discards a half-drawn polygon.
  useEffect(() => {
    if (tool !== 'polygon') setPoly({ pts: [], hover: null })
    if (tool !== 'magnetic') setMagnet(null)
  }, [tool])

  const closePoly = useCallback((pts: Pt[], sticky: boolean) => {
    if (pts.length >= 3) P.current.onCreate({ kind: 'polygon', points: pts }, sticky)
    setPoly({ pts: [], hover: null })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      )
        return
      if (e.key === 'Escape') {
        gesture.current = null
        setDraw(null)
        setPoly({ pts: [], hover: null })
        P.current.onCancelTool()
      } else if (tool === 'polygon' && poly.pts.length > 0) {
        if (e.key === 'Enter') closePoly(poly.pts, e.shiftKey)
        if (e.key === 'Backspace') {
          e.preventDefault()
          setPoly((s) => ({ ...s, pts: s.pts.slice(0, -1) }))
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tool, poly.pts, closePoly])

  const local = (e: RP): Pt => {
    const svg = rectRef.current?.ownerSVGElement
    const r = svg?.getBoundingClientRect()
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)]
  }

  // Quadrant groups (four rects sharing a quad id) act as one object with a movable cross.
  const quads = new Map<string, GateDoc[]>()
  const plain: GateDoc[] = []
  for (const g of gates) {
    if (g.quadId && quadSplit(g.shape)) {
      const arr = quads.get(g.quadId) ?? []
      arr.push(g)
      quads.set(g.quadId, arr)
    } else plain.push(g)
  }

  const pickGate = (px: number, py: number): { gate: GateDoc; hit: Hit } | null => {
    const order = [...plain].reverse()
    order.sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId))
    // Handles of the selected gate win; otherwise the topmost gate under the cursor.
    for (const g of order) {
      const hit = hitTestShape(g.shape, m, px, py)
      if (hit) return { gate: g, hit }
    }
    return null
  }
  const pickQuad = (px: number, py: number) => {
    for (const [qid, list] of quads) {
      const s = list[0] ? quadSplit(list[0].shape) : null
      if (!s) continue
      // A split point outside the plot is grabbed by its pinned handle and jumps to the pointer.
      const c = m.toPx([s.x, s.y])
      const pc = pin(c)
      if (isPinned(c, pc) && Math.hypot(px - pc[0], py - pc[1]) <= PIN_TOL)
        return { qid, list, part: 'center' as const, split: s, pinned: true }
      const part = hitTestQuad(s, m, px, py)
      if (part) return { qid, list, part, split: s, pinned: false }
    }
    return null
  }

  // ---------- handles outside the plot ----------
  const { box } = m
  /** Pixel position clamped to the plot border (huge values are kept finite first). */
  const pin = (p: Pt): Pt => {
    const f = (v: number, lo: number, hi: number) =>
      Number.isNaN(v) ? lo : Math.min(hi, Math.max(lo, v))
    return [f(p[0], box.x, box.x + box.w), f(p[1], box.y, box.y + box.h)]
  }
  const isPinned = (p: Pt, q: Pt) => Math.abs(p[0] - q[0]) > 0.5 || Math.abs(p[1] - q[1]) > 0.5
  const handlesOf = (g: GateDoc): GateHandle[] => {
    const s = g.shape
    switch (s.kind) {
      case 'rect': {
        const r = resolveRect(s, m)
        const L = m.px(r.x0)
        const R = m.px(r.x1)
        const T = m.py(r.y1)
        const B = m.py(r.y0)
        // Side handles sit at the middle of the visible part of the side.
        const [cx, cy] = [
          (pin([L, T])[0] + pin([R, B])[0]) / 2,
          (pin([L, T])[1] + pin([R, B])[1]) / 2,
        ]
        const out: GateHandle[] = []
        const add = (key: string, hit: Hit, at: Pt, val: Pt, ok: boolean, open = false) => {
          if (ok) out.push({ key, hit, at, val, round: open, ...(open ? { open } : {}) })
        }
        const { open } = r
        add('ul', { part: 'corner', which: 'ul' }, [L, T], [r.x0, r.y1], !open.w && !open.n)
        add('ur', { part: 'corner', which: 'ur' }, [R, T], [r.x1, r.y1], !open.e && !open.n)
        add('lr', { part: 'corner', which: 'lr' }, [R, B], [r.x1, r.y0], !open.e && !open.s)
        add('ll', { part: 'corner', which: 'll' }, [L, B], [r.x0, r.y0], !open.w && !open.s)
        add('n', { part: 'side', which: 'n' }, [cx, T], [m.vx(cx), r.y1], !open.n)
        add('e', { part: 'side', which: 'e' }, [R, cy], [r.x1, m.vy(cy)], !open.e)
        add('s', { part: 'side', which: 's' }, [cx, B], [m.vx(cx), r.y0], !open.s)
        add('w', { part: 'side', which: 'w' }, [L, cy], [r.x0, m.vy(cy)], !open.w)
        // Open sides keep a handle on the frame: dragging it in gives the side a value again.
        add('on', { part: 'side', which: 'n' }, [cx, T], [m.vx(cx), r.y1], open.n, true)
        add('oe', { part: 'side', which: 'e' }, [R, cy], [r.x1, m.vy(cy)], open.e, true)
        add('os', { part: 'side', which: 's' }, [cx, B], [m.vx(cx), r.y0], open.s, true)
        add('ow', { part: 'side', which: 'w' }, [L, cy], [r.x0, m.vy(cy)], open.w, true)
        return out
      }
      case 'range': {
        const mid = box.y + box.h / 2
        return (['lo', 'hi'] as const).flatMap((which, i) => {
          const raw = s.x[i]
          const open = raw === null || raw === undefined
          const [lo, hi] = m.xr[0] <= m.xr[1] ? m.xr : [m.xr[1], m.xr[0]]
          const v = open ? (i === 0 ? lo : hi) : raw
          return [
            {
              key: which,
              hit: { part: 'bound', which },
              at: [m.px(v), mid],
              val: [v, m.vy(mid)],
              round: open,
              ...(open ? { open } : {}),
            },
          ]
        })
      }
      case 'polygon':
        return s.points.map((p, i) => ({
          key: `v${i}`,
          hit: { part: 'vertex', index: i },
          at: m.toPx(p),
          val: p,
          round: true,
        }))
      case 'ellipse': {
        const hd = ellipseHandles(s, m)
        return [
          ...(['a+', 'a-', 'b+', 'b-'] as const).map((k) => ({
            key: k,
            hit: { part: 'handle', which: k } as Hit,
            at: m.toPx(hd[k]),
            val: hd[k],
            round: false,
          })),
          {
            key: 'rot',
            hit: { part: 'handle', which: 'rot' },
            at: hd.rotPx,
            val: null,
            round: true,
          },
        ]
      }
      case 'boolean':
        return []
    }
  }
  /** Pinned (off-plot) handle of the selected gate under the pointer. */
  const pickPinned = (px: number, py: number) => {
    const g = plain.find((x) => x.id === selectedId)
    if (!g) return null
    for (const h of handlesOf(g)) {
      const q = pin(h.at)
      if ((h.open || isPinned(h.at, q)) && Math.hypot(px - q[0], py - q[1]) <= PIN_TOL)
        return { gate: g, h }
    }
    return null
  }
  /** Updates moving every rect of a quadrant group to a new split point. */
  const quadUpdates = (ids: string[], xs: number, ys: number) =>
    ids.flatMap((id) => {
      const gd = gates.find((x) => x.id === id)
      if (gd?.shape.kind !== 'rect') return []
      const s = gd.shape
      const shape: Shape = {
        kind: 'rect',
        x: [s.x[0] === null ? null : xs, s.x[1] === null ? null : xs],
        y: [s.y[0] === null ? null : ys, s.y[1] === null ? null : ys],
      }
      return [{ id, shape }]
    })

  const onPointerDown = (e: RP) => {
    if (e.button !== 0) return
    const [px, py] = local(e)
    const val = m.toVal([px, py])
    const target = e.currentTarget
    if (tool === 'select') {
      const pinned = pickPinned(px, py)
      if (pinned) {
        // An off-plot handle jumps to the pointer, so it comes back in with the first movement.
        const { gate, h } = pinned
        target.setPointerCapture(e.pointerId)
        gesture.current = {
          kind: 'move',
          gateId: gate.id,
          hit: h.hit,
          start: closeSides(gate.shape, m, sidesOfHit(h.hit)),
          from: h.val ?? val,
          anchor: h.val,
          key: `gate-${gate.id}-${Date.now()}`,
        }
        return
      }
      const q = pickQuad(px, py)
      if (q) {
        target.setPointerCapture(e.pointerId)
        props.onSelect(q.list[0]?.id ?? null)
        gesture.current = {
          kind: 'quad',
          ids: q.list.map((g) => g.id),
          part: q.part,
          start: q.split,
          from: q.pinned ? [q.split.x, q.split.y] : val,
          key: `quad-${q.qid}-${Date.now()}`,
        }
        return
      }
      const picked = pickGate(px, py)
      if (!picked) {
        props.onSelect(null)
        return
      }
      const { gate, hit } = picked
      props.onSelect(gate.id)
      const key = `gate-${gate.id}-${Date.now()}`
      let start = gate.shape
      let h = hit
      let anchor: Pt | null = handlesOf(gate).find((x) => sameHit(x.hit, hit))?.val ?? null
      if (gate.shape.kind === 'polygon') {
        if (hit.part === 'vertex' && e.altKey) {
          const next = removeVertex(gate.shape, hit.index)
          if (next) props.onEdit([{ id: gate.id, shape: next }], key)
          return
        }
        if (hit.part === 'edge') {
          const pts = gate.shape.points.map((p) => m.toPx(p))
          const a = at(pts, hit.index)
          const b = at(pts, (hit.index + 1) % pts.length)
          const proj = distToSegment([px, py], a, b).at
          anchor = m.toVal(proj)
          start = insertVertex(gate.shape, hit.index, anchor)
          props.onEdit([{ id: gate.id, shape: start }], key)
          h = { part: 'vertex', index: hit.index + 1 }
        }
      }
      target.setPointerCapture(e.pointerId)
      start = closeSides(start, m, sidesOfHit(h))
      gesture.current = { kind: 'move', gateId: gate.id, hit: h, start, from: val, anchor, key }
      return
    }
    if (tool === 'magnetic' || tool === 'quadrant') {
      if (props.histogram) return
      target.setPointerCapture(e.pointerId)
      gesture.current = { kind: 'click', tool, at: val }
      return
    }
    if (tool === 'polygon') {
      if (props.histogram) return
      const first = poly.pts[0]
      const closing =
        poly.pts.length >= 3 &&
        (e.detail >= 2 || (first && Math.hypot(m.px(first[0]) - px, m.py(first[1]) - py) <= 8))
      if (closing) closePoly(poly.pts, e.shiftKey)
      else setPoly((s) => ({ pts: [...s.pts, val], hover: val }))
      return
    }
    // rect / ellipse / range: drag out a box
    if (props.histogram && tool !== 'range') return
    target.setPointerCapture(e.pointerId)
    gesture.current = { kind: 'draw', tool, p0: val }
    setDraw({ tool, p0: val, p1: val })
  }

  const onPointerMove = (e: RP) => {
    const [px, py] = local(e)
    const val = m.toVal([px, py])
    const g = gesture.current
    if (!g) {
      if (tool === 'polygon' && poly.pts.length > 0) setPoly((s) => ({ ...s, hover: val }))
      if (tool === 'magnetic' && !props.histogram) {
        // Preview the snapped outline under the cursor, at most once per frame.
        cancelAnimationFrame(magnetRaf.current)
        magnetRaf.current = requestAnimationFrame(() => setMagnet(P.current.magnetic(val)))
      }
      if (tool === 'select') {
        if (pickPinned(px, py)) return setHoverCursor('pointer')
        const q = pickQuad(px, py)
        if (q)
          return setHoverCursor(
            q.part === 'center' ? 'move' : q.part === 'vline' ? 'col-resize' : 'row-resize',
          )
        const picked = pickGate(px, py)
        if (!picked) return setHoverCursor('default')
        const h = picked.hit
        setHoverCursor(
          h.part === 'vertex' || h.part === 'corner' || h.part === 'handle'
            ? 'pointer'
            : h.part === 'edge'
              ? 'copy'
              : h.part === 'side' || h.part === 'bound'
                ? 'ew-resize'
                : 'move',
        )
      } else setHoverCursor('crosshair')
      return
    }
    if (g.kind === 'move') {
      // Handles stop a little past the plot edge and a dragged body keeps a part inside, so a gate
      // can't be lost off the plot by dragging.
      let to = val
      if (g.hit.part === 'body') to = clampBodyDrag(g.start, g.from, val, m.xr, m.yr)
      else if (g.anchor) {
        const off: Pt = [g.anchor[0] - g.from[0], g.anchor[1] - g.from[1]]
        const c = clampToView([val[0] + off[0], val[1] + off[1]], m.xr, m.yr)
        to = [c[0] - off[0], c[1] - off[1]]
      }
      // A side dragged onto the frame opens; dragged back in it gets a value again.
      const moved = dragShape(g.start, g.hit, g.from, to)
      schedule([{ id: g.gateId, shape: openAtEdges(moved, m, sidesOfHit(g.hit)) }], g.key)
    } else if (g.kind === 'quad') {
      const c = clampToView(
        [g.start.x + val[0] - g.from[0], g.start.y + val[1] - g.from[1]],
        m.xr,
        m.yr,
      )
      const xs = g.part === 'hline' ? g.start.x : c[0]
      const ys = g.part === 'vline' ? g.start.y : c[1]
      schedule(quadUpdates(g.ids, xs, ys), g.key)
    } else if (g.kind === 'draw') {
      setDraw({ tool: g.tool, p0: g.p0, p1: val })
    } else if (g.kind === 'label') {
      setOffsets((o) => ({
        ...o,
        [g.gateId]: [g.start[0] + (px - g.fromPx[0]), g.start[1] + (py - g.fromPx[1])],
      }))
    }
  }

  const onPointerUp = (e: RP) => {
    const g = gesture.current
    gesture.current = null
    if (!g) return
    if (raf.current) {
      cancelAnimationFrame(raf.current)
      flush()
    }
    if (g.kind === 'click') {
      if (g.tool === 'quadrant') {
        props.onCreateQuad(g.at[0], g.at[1], e.shiftKey)
        return
      }
      const shape = props.magnetic(g.at)
      setMagnet(null)
      if (shape) props.onCreate(shape, e.shiftKey)
      return
    }
    if (g.kind === 'draw') {
      const [px, py] = local(e)
      const p1 = m.toVal([px, py])
      const dx = Math.abs(m.px(p1[0]) - m.px(g.p0[0]))
      const dy = Math.abs(m.py(p1[1]) - m.py(g.p0[1]))
      setDraw(null)
      const big = g.tool === 'range' ? dx >= MIN_DRAG_PX : dx >= MIN_DRAG_PX && dy >= MIN_DRAG_PX
      if (!big) return
      const shape =
        g.tool === 'rect'
          ? rectFromDrag(g.p0, p1)
          : g.tool === 'ellipse'
            ? ellipseFromDrag(g.p0, p1)
            : rangeFromDrag(g.p0, p1)
      // Drawn to (or past) the frame: that side is open-ended.
      props.onCreate(openAtEdges(shape, m, ['w', 'e', 's', 'n']), e.shiftKey)
    }
  }

  // Keyboard: Enter makes a default gate in the middle of the view; arrows move the selected gate.
  const onKeyDown = (e: ReactKeyboardEvent<SVGRectElement>) => {
    if (e.key === 'Enter' && (tool === 'rect' || tool === 'ellipse' || tool === 'range')) {
      if (props.histogram && tool !== 'range') return
      e.preventDefault()
      const p0 = m.toVal([box.x + box.w / 3, box.y + (box.h * 2) / 3])
      const p1 = m.toVal([box.x + (box.w * 2) / 3, box.y + box.h / 3])
      const shape =
        tool === 'rect'
          ? rectFromDrag(p0, p1)
          : tool === 'ellipse'
            ? ellipseFromDrag(p0, p1)
            : rangeFromDrag(p0, p1)
      props.onCreate(shape, false)
      return
    }
    const dir: Record<string, Pt> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }
    const d = dir[e.key]
    if (!d || tool !== 'select' || !selectedId || e.altKey || e.metaKey || e.ctrlKey) return
    const g = gates.find((x) => x.id === selectedId)
    if (!g || g.shape.kind === 'boolean') return
    e.preventDefault()
    const step = e.shiftKey ? 20 : 2
    const c: Pt = [box.x + box.w / 2, box.y + box.h / 2]
    const from = m.toVal(c)
    const to = m.toVal([c[0] + d[0] * step, c[1] + d[1] * step])
    const delta: Pt = [to[0] - from[0], props.histogram ? 0 : to[1] - from[1]]
    const key = `nudge-${g.id}`
    const qs = quadSplit(g.shape)
    if (g.quadId && qs) {
      const ids = gates.filter((x) => x.quadId === g.quadId).map((x) => x.id)
      onEdit(quadUpdates(ids, qs.x + delta[0], qs.y + delta[1]), key)
    } else onEdit([{ id: g.id, shape: dragShape(g.shape, { part: 'body' }, [0, 0], delta) }], key)
  }

  const onContextMenu = (e: RME) => {
    e.preventDefault()
    if (tool !== 'select') return
    const svg = rectRef.current?.ownerSVGElement
    const r = svg?.getBoundingClientRect()
    const px = e.clientX - (r?.left ?? 0)
    const py = e.clientY - (r?.top ?? 0)
    const q = pickQuad(px, py)
    const picked = q ? null : pickGate(px, py)
    const id = q ? (q.list[0]?.id ?? null) : (picked?.gate.id ?? null)
    if (id) props.onSelect(id)
    props.onContextMenu(id, e.clientX, e.clientY)
  }

  const onDoubleClick = (e: RME) => {
    if (tool !== 'select') return
    const svg = rectRef.current?.ownerSVGElement
    const r = svg?.getBoundingClientRect()
    const px = e.clientX - (r?.left ?? 0)
    const py = e.clientY - (r?.top ?? 0)
    const q = pickQuad(px, py)
    const picked = q ? null : pickGate(px, py)
    if (picked) props.onDrill(picked.gate.id)
  }

  // ---------- rendering ----------
  const labelOf = (g: GateDoc) => `${g.name}  ${fmtPct(props.counts?.[g.id], props.parentCount)}`
  // Labels that would overlap are pushed apart vertically (hand-placed labels stay where they are).
  const nudge = nudgeLabels(
    gates.flatMap((g) => {
      const a = labelAnchor(g.shape, m)
      if (!a || offsets[g.id]) return []
      return [{ id: g.id, x: a[0], y: a[1] - 4, w: labelOf(g).length * 6.6 + 4, h: 14 }]
    }),
    m.box.y + 10,
    m.box.y + m.box.h - 2,
  )
  const label = (g: GateDoc, anchor: Pt | null) => {
    if (!anchor) return null
    const off = offsets[g.id] ?? [0, nudge[g.id] ?? 0]
    const x = anchor[0] + off[0]
    const y = anchor[1] + off[1]
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: pointer-driven label nudge on a canvas overlay; keyboard rename is F2
      <text
        key={`l-${g.id}`}
        x={x}
        y={y}
        textAnchor="middle"
        className="fs-g-gatelabel"
        data-gate-label={g.id}
        style={{ cursor: tool === 'select' ? 'grab' : 'default', pointerEvents: 'auto' }}
        onPointerDown={(e) => {
          if (tool !== 'select' || e.button !== 0) return
          e.stopPropagation()
          props.onSelect(g.id)
          rectRef.current?.setPointerCapture(e.pointerId)
          const [px, py] = local(e)
          gesture.current = { kind: 'label', gateId: g.id, start: off, fromPx: [px, py] }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation()
          props.onStartRename(g.id)
        }}
      >
        {labelOf(g)}
      </text>
    )
  }

  const stroke = (g: GateDoc) => g.color ?? 'var(--fs-accent)'
  const selected = (g: GateDoc) => g.id === selectedId
  const common = (g: GateDoc) => ({
    stroke: stroke(g),
    strokeWidth: selected(g) ? 2.4 : 1.6,
    strokeDasharray: props.tailored.has(g.id) ? '5 3' : undefined,
    fill: stroke(g),
    fillOpacity: selected(g) ? 0.14 : 0.07,
    className: 'fs-g-gate',
  })
  /** Outlines are clipped to the plot; handles are not (off-plot ones are pinned to the border). */
  const clip = `url(#${clipId})`
  const handle = (key: string, at: Pt, round = false) => {
    const p = pin(at)
    const off = isPinned(at, p)
    const cls = off ? 'fs-g-handle fs-g-handle-off' : 'fs-g-handle'
    const tid = off ? 'offplot-handle' : undefined
    const shape = round ? (
      <circle cx={p[0]} cy={p[1]} r={4.5} className={cls} data-testid={tid} />
    ) : (
      <rect x={p[0] - 4} y={p[1] - 4} width={8} height={8} className={cls} data-testid={tid} />
    )
    if (!off) return <g key={key}>{shape}</g>
    // Arrow just outside the border, pointing to where the handle really is.
    const dx = Number.isFinite(at[0]) ? at[0] - p[0] : Math.sign(at[0])
    const dy = Number.isFinite(at[1]) ? at[1] - p[1] : Math.sign(at[1])
    const len = Math.hypot(dx, dy) || 1
    const [ux, uy] = [dx / len, dy / len]
    const tip: Pt = [p[0] + ux * 15, p[1] + uy * 15]
    const base: Pt = [p[0] + ux * 8, p[1] + uy * 8]
    const arrow = `M${tip.join(',')}L${base[0] - uy * 4},${base[1] + ux * 4}L${base[0] + uy * 4},${base[1] - ux * 4}Z`
    return (
      <g key={key}>
        <path d={arrow} className="fs-g-offarrow" />
        {shape}
      </g>
    )
  }

  const drawGate = (g: GateDoc) => {
    const s = g.shape
    const sel = selected(g)
    const hs = sel ? handlesOf(g).map((h) => handle(h.key, h.at, h.round)) : null
    const lbl = offView.has(g.id) ? null : label(g, labelAnchor(s, m))
    switch (s.kind) {
      case 'rect': {
        const r = resolveRect(s, m)
        const L = m.px(r.x0)
        const R = m.px(r.x1)
        const T = m.py(r.y1)
        const B = m.py(r.y0)
        return (
          <g key={g.id}>
            <rect
              x={Math.min(L, R)}
              y={Math.min(T, B)}
              width={Math.abs(R - L)}
              height={Math.abs(B - T)}
              clipPath={clip}
              {...common(g)}
            />
            {hs}
            {lbl}
          </g>
        )
      }
      case 'range': {
        const a = m.px(s.x[0] ?? m.xr[0])
        const b = m.px(s.x[1] ?? m.xr[1])
        const { y, h } = m.box
        return (
          <g key={g.id}>
            <g clipPath={clip}>
              <rect
                x={Math.min(a, b)}
                y={y}
                width={Math.abs(b - a)}
                height={h}
                {...common(g)}
                fillOpacity={sel ? 0.16 : 0.09}
              />
              <line
                x1={a}
                x2={a}
                y1={y}
                y2={y + h}
                stroke={stroke(g)}
                strokeWidth={sel ? 2.4 : 1.6}
              />
              <line
                x1={b}
                x2={b}
                y1={y}
                y2={y + h}
                stroke={stroke(g)}
                strokeWidth={sel ? 2.4 : 1.6}
              />
            </g>
            {hs}
            {lbl}
          </g>
        )
      }
      case 'polygon': {
        const pts = s.points.map((p) => m.toPx(p))
        return (
          <g key={g.id}>
            <polygon
              points={pts.map((p) => p.join(',')).join(' ')}
              clipPath={clip}
              {...common(g)}
            />
            {hs}
            {lbl}
          </g>
        )
      }
      case 'ellipse': {
        const pts = ellipsePolygon(s, 72).map((p) => m.toPx(p))
        const hd = ellipseHandles(s, m)
        return (
          <g key={g.id}>
            <g clipPath={clip}>
              <polygon points={pts.map((p) => p.join(',')).join(' ')} {...common(g)} />
              {sel && (
                <line
                  x1={hd.rotFromPx[0]}
                  y1={hd.rotFromPx[1]}
                  x2={hd.rotPx[0]}
                  y2={hd.rotPx[1]}
                  stroke={stroke(g)}
                />
              )}
            </g>
            {hs}
            {lbl}
          </g>
        )
      }
      case 'boolean':
        return null
    }
  }

  const drawQuad = (qid: string, list: GateDoc[]) => {
    const s = list[0] ? quadSplit(list[0].shape) : null
    if (!s) return null
    const cx = m.px(s.x)
    const cy = m.py(s.y)
    const { x, y, w, h } = m.box
    const sel = list.some((g) => g.id === selectedId)
    const col = list[0]?.color ?? 'var(--fs-accent)'
    const c = pin([cx, cy])
    return (
      <g key={qid}>
        <g clipPath={clip}>
          <line x1={cx} x2={cx} y1={y} y2={y + h} stroke={col} strokeWidth={sel ? 2.4 : 1.6} />
          <line x1={x} x2={x + w} y1={cy} y2={cy} stroke={col} strokeWidth={sel ? 2.4 : 1.6} />
        </g>
        {isPinned([cx, cy], c) ? (
          handle('c', [cx, cy], true)
        ) : (
          <circle cx={cx} cy={cy} r={sel ? 5 : 3.5} className="fs-g-handle" />
        )}
        {!offView.has(qid) && list.map((g) => label(g, labelAnchor(g.shape, m)))}
      </g>
    )
  }

  // Gates with nothing inside the window: listed in a corner chip that brings them back.
  const offList: { id: string; name: string; ids: string[]; shape: Shape }[] = []
  for (const g of plain)
    if (outsideView(g.shape, m.xr, m.yr))
      offList.push({ id: g.id, name: g.name, ids: [g.id], shape: g.shape })
  for (const [qid, list] of quads) {
    const s = list[0] ? quadSplit(list[0].shape) : null
    const [x0, x1] = [Math.min(...m.xr), Math.max(...m.xr)]
    const [y0, y1] = [Math.min(...m.yr), Math.max(...m.yr)]
    if (s && (s.x < x0 || s.x > x1) && (s.y < y0 || s.y > y1))
      offList.push({
        id: qid,
        name: 'Quadrant gate',
        ids: list.map((g) => g.id),
        shape: { kind: 'polygon', points: [[s.x, s.y]] },
      })
  }
  const offView = new Set(offList.map((o) => o.id))
  const bringIn = (o: (typeof offList)[number]) => {
    const [dx, dy] = intoViewOffset(o.shape, m.xr, m.yr)
    const key = `bring-${o.id}-${Date.now()}`
    const first = gates.find((g) => g.id === o.ids[0])
    if (!first) return
    const qs = quadSplit(first.shape)
    if (first.quadId && qs) onEdit(quadUpdates(o.ids, qs.x + dx, qs.y + dy), key)
    else
      onEdit(
        [{ id: first.id, shape: dragShape(first.shape, { part: 'body' }, [0, 0], [dx, dy]) }],
        key,
      )
    props.onSelect(first.id)
  }
  const showIt = (o: (typeof offList)[number]) => {
    const r = viewIncluding(o.shape, m.xr, m.yr)
    props.onShowRange?.(r.x, props.histogram ? null : r.y)
  }

  // Draft previews while drawing.
  const preview = () => {
    if (draw) {
      const a = m.toPx(draw.p0)
      const b = m.toPx(draw.p1)
      const x = Math.min(a[0], b[0])
      const y = draw.tool === 'range' ? m.box.y : Math.min(a[1], b[1])
      const w = Math.abs(b[0] - a[0])
      const h = draw.tool === 'range' ? m.box.h : Math.abs(b[1] - a[1])
      return draw.tool === 'ellipse' ? (
        <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} className="fs-g-draft" />
      ) : (
        <rect x={x} y={y} width={w} height={h} className="fs-g-draft" />
      )
    }
    if (tool === 'magnetic' && magnet) {
      return (
        <polygon
          points={magnet.points.map((p) => m.toPx(p).join(',')).join(' ')}
          className="fs-g-magnet"
        />
      )
    }
    if (tool === 'polygon' && poly.pts.length > 0) {
      const pts = poly.pts.map((p) => m.toPx(p))
      const hv = poly.hover ? m.toPx(poly.hover) : null
      return (
        <g className="fs-g-draftpoly">
          <polyline
            points={[...pts, ...(hv ? [hv] : [])].map((p) => p.join(',')).join(' ')}
            className="fs-g-draft"
            fill="none"
          />
          {pts.map((p, i) => (
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: draft vertices are positional
              key={`${p[0]}-${p[1]}-${i}`}
              cx={p[0]}
              cy={p[1]}
              r={i === 0 ? 5 : 3}
              className="fs-g-handle"
            />
          ))}
        </g>
      )
    }
    return null
  }

  const renamingGate = props.renamingId ? gates.find((g) => g.id === props.renamingId) : undefined
  const renameAnchor = renamingGate ? labelAnchor(renamingGate.shape, m) : null

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={m.box.x} y={m.box.y} width={m.box.w} height={m.box.h} />
        </clipPath>
      </defs>
      {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: focusable plot surface with its own keys (Enter makes a gate, arrows move it) */}
      <rect
        ref={rectRef}
        tabIndex={0}
        role="application"
        aria-label={props.label ?? 'Plot'}
        aria-roledescription="plot"
        onKeyDown={onKeyDown}
        x={m.box.x}
        y={m.box.y}
        width={m.box.w}
        height={m.box.h}
        fill="transparent"
        className="fs-g-hitarea"
        data-testid={props.testId ?? 'gate-hitarea'}
        style={{ cursor: tool === 'select' ? hoverCursor : 'crosshair', touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          gesture.current = null
          setDraw(null)
        }}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      />
      <g style={{ pointerEvents: 'none' }}>
        {plain.filter((g) => !selected(g)).map(drawGate)}
        {[...quads].map(([qid, list]) => drawQuad(qid, list))}
        {plain.filter(selected).map(drawGate)}
        <g clipPath={clip}>{preview()}</g>
      </g>
      {host &&
        offList.length > 0 &&
        createPortal(
          <div
            className="fs-g-offview"
            data-testid="offview-chip"
            style={{ left: m.box.x + 8, top: m.box.y + 8, maxWidth: m.box.w - 16 }}
          >
            {offList.slice(0, 3).map((o) => (
              <div key={o.id} className="fs-g-offrow">
                <span className="fs-g-offname">{o.name} is outside the view</span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  className="fs-g-linkbtn"
                  title="Move the gate into the middle of the plot (undo with Ctrl+Z)"
                  onClick={() => bringIn(o)}
                >
                  Bring into view
                </button>
                {props.onShowRange && (
                  <button
                    type="button"
                    className="fs-g-linkbtn"
                    title="Zoom the plot out so the gate shows where it is"
                    onClick={() => showIt(o)}
                  >
                    Zoom out to it
                  </button>
                )}
              </div>
            ))}
            {offList.length > 3 && (
              <div className="fs-g-dim">{offList.length - 3} more outside the view</div>
            )}
          </div>,
          host,
        )}
      {host &&
        renamingGate &&
        renameAnchor &&
        createPortal(
          <input
            className="fs-g-rename"
            // biome-ignore lint/a11y/noAutofocus: inline rename starts focused by design
            autoFocus
            aria-label="Gate name"
            key={renamingGate.id}
            maxLength={NAME_MAX}
            defaultValue={renamingGate.name}
            style={{
              left: renameAnchor[0] + (offsets[renamingGate.id]?.[0] ?? 0),
              top: renameAnchor[1] + (offsets[renamingGate.id]?.[1] ?? 0),
            }}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
              e.stopPropagation()
              if (e.key === 'Enter' || e.key === 'Escape') {
                props.onRename(renamingGate.id, e.key === 'Enter' ? e.currentTarget.value : null)
                // Back to the plot, where the arrow keys move the gate just named.
                rectRef.current?.focus({ preventScroll: true })
              }
              if (e.key === 'Tab' && renamingGate.quadId) {
                // Quadrants are named one after another.
                e.preventDefault()
                const quad = gates.filter((g) => g.quadId === renamingGate.quadId)
                const i = quad.findIndex((g) => g.id === renamingGate.id)
                const next = quad[(i + (e.shiftKey ? quad.length - 1 : 1)) % quad.length]
                props.onRename(renamingGate.id, e.currentTarget.value)
                if (next && next.id !== renamingGate.id) props.onStartRename(next.id)
              }
            }}
            onBlur={(e) => props.onRename(renamingGate.id, e.currentTarget.value)}
          />,
          host,
        )}
    </g>
  )
}
