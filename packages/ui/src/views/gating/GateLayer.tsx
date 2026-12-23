import {
  clearOfHandles,
  distToSegment,
  dragShape,
  ellipseFromDrag,
  ellipseHandles,
  ellipsePolygon,
  fitLabel,
  freeSpan,
  freeSpot,
  freeWidth,
  HIT_TOLERANCE,
  type Hit,
  hitTestQuad,
  hitTestShape,
  insertVertex,
  keepsStart,
  LABEL_CHAR_PX,
  type LabelBox,
  labelAnchor,
  labelWidth,
  type Mapper,
  markerSigned,
  nudgeLabels,
  type Pt,
  type QuadPart,
  rangeFromDrag,
  rectFromDrag,
  removeVertex,
  resolveRect,
  shapeBoxPx,
  startCut,
  textUnits,
} from '@flowstate/plot-engine'
import type { Shape } from '@flowstate/schemas'
import type { GateDoc } from '@flowstate/state'
import { useAtom } from 'jotai'
import {
  type CSSProperties,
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
import { settings, useSettings } from '../../shell/settings'
import { modalOpen } from '../../shell/useShortcuts'
import { type GateTool, labelOffsetsAtom } from './atoms'
import {
  alignOpenStretch,
  clampArm,
  clampAtAxis,
  clampBodyDrag,
  clampToView,
  closeSides,
  extendPolygon,
  type FullExtent,
  farEdge,
  fmtCount,
  fmtPct,
  type GateSide,
  intoViewOffset,
  isFar,
  isToolKeyOverAutoName,
  NAME_MAX,
  OPEN_SNAP_PX,
  openAtEdges,
  openSides,
  opensAt,
  ordered,
  outsideView,
  panRange,
  polygonOpenStretches,
  type QuadEnd,
  type QuadGeom,
  quadEnds,
  quadFrameHandles,
  quadGeom,
  quadPartOfRect,
  quadSetUpdates,
  quadTilted,
  sidesOfHit,
  snapLine,
  snapPolygonToAxis,
  snapToAxis,
  tiltAtPoint,
  viewIncluding,
  withArm,
} from './lib'
import { SignedSvg } from './SignedName'

const MIN_DRAG_PX = 5
/** Band (px) outside the frame where a drawing drag may start or end (the axis margin). */
const MARGIN_HIT_PX = 22
/** Same for the polygon tool: the whole plot cell (the svg clips it). */
const POLY_HIT_PX = 2000

const ALL_SIDES: GateSide[] = ['w', 'e', 's', 'n']
/** Wording of the hint shown while a side is in the open-ended snap zone. */
const SIDE_WORDS: Record<GateSide, string> = {
  w: 'everything to the left',
  e: 'everything to the right',
  s: 'everything below',
  n: 'everything above',
}
export const openHint = (sides: readonly GateSide[]): string | null =>
  sides.length === 0
    ? null
    : `Open-ended: includes ${sides.map((s) => SIDE_WORDS[s]).join(' and ')}`
/** Pick radius (px) of a handle pinned to the plot border. */
const PIN_TOL = 9
/** Reach of the handle that turns a quadrant line, at its end on the plot frame (px). */
const TILT_TOL = 10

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

/** A shape change; `quadTilt` rides along for quadrant gates (null: straight again). */
export type EditUpdate = { id: string; shape: Shape; quadTilt?: GateDoc['quadTilt'] | null }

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
      start: QuadGeom
      from: Pt
      key: string
    }
  | { kind: 'qtilt'; ids: string[]; end: QuadEnd; geom: QuadGeom; key: string }
  | { kind: 'draw'; tool: 'rect' | 'ellipse' | 'range'; p0: Pt }
  | { kind: 'label'; gateId: string; start: [number, number]; fromPx: Pt }
  /** Magnetic and quadrant gates are made on release, so the name box opened after it keeps focus. */
  | { kind: 'click'; tool: 'magnetic' | 'quadrant'; at: Pt }
  /** Pan: the pointer's start (pixels) and the axis ranges then. */
  | { kind: 'pan'; fromPx: Pt; xr: [number, number]; yr: [number, number] }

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
  /** Gates picked together (two or more): all drawn selected, arrows move them as one. */
  selectedIds?: ReadonlySet<string> | undefined
  renamingId: string | null
  host: HTMLElement | null
  /** `extend` (Shift): add or remove the gate in the multi-selection instead of replacing it. */
  onSelect: (id: string | null, extend?: boolean) => void
  onDrill: (id: string) => void
  onCreate: (shape: Shape, sticky: boolean) => void
  onCreateQuad: (x: number, y: number, sticky: boolean) => void
  onEdit: (updates: EditUpdate[], key: string) => void
  onStartRename: (id: string) => void
  /** `null` cancels. */
  onRename: (id: string, name: string | null) => void
  onCancelTool: () => void
  /** Right-click on a gate (or empty plot area: `null`). */
  onContextMenu: (id: string | null, clientX: number, clientY: number) => void
  /** Polygon that wraps the population around a scale-space point, or `null` when there is none. */
  magnetic: (at: Pt) => Extract<Shape, { kind: 'polygon' }> | null
  /** A short message for the user (a toast). */
  onSay?: (text: string) => void
  /** Where Enter centres a quadrant (scale units): between the populations, else the median. */
  median?: () => Pt | null
  /** The gate Enter makes with the magnetic tool: round the densest population. */
  keyMagnetic?: () => Extract<Shape, { kind: 'polygon' }> | null
  /** Change the plot's visible window (to reveal a gate outside it); y is null on histograms. */
  onShowRange?: (x: [number, number], y: [number, number] | null) => void
  /** Test id of the hit area (only the active plot of a grid uses the default). */
  testId?: string
  /** The scale's full extent per axis: sides reaching it become open-ended (unknown: none do). */
  full?: FullExtent
  /** Accessible name of the focusable plot surface, e.g. "Plot: FSC-A vs SSC-A". */
  label?: string
  /** What the plot shows, for its text alternative: "Sample, population, N events, X vs Y". */
  summary?: string
}

/** Busy checks of every mounted layer, and the Escape decision made once per key press. */
const layerBusy = new Set<() => boolean>()
const escDecision = new WeakMap<KeyboardEvent, { clear: boolean; done: boolean }>()

const at = <T,>(a: readonly T[], i: number): T => a[i] as T

/** Full extent not known (yet): no side opens. */
/** The smallest range holding both (kept in the order of `a`). */
const spanUnion = (a: [number, number], b: [number, number]): [number, number] => {
  const lo = Math.min(a[0], a[1], b[0], b[1])
  const hi = Math.max(a[0], a[1], b[0], b[1])
  return a[0] <= a[1] ? [lo, hi] : [hi, lo]
}

const NO_EXTENT: FullExtent = {
  x: [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
  y: [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
}

/** The shape a drawing drag from p0 to p1 makes. */
const drawnShape = (tool: 'rect' | 'ellipse' | 'range', p0: Pt, p1: Pt): Shape =>
  tool === 'rect'
    ? rectFromDrag(p0, p1)
    : tool === 'ellipse'
      ? ellipseFromDrag(p0, p1)
      : rangeFromDrag(p0, p1)

/** The other arm of the same line of a quadrant cross. */
const OPPOSITE: Record<QuadEnd, QuadEnd> = { hr: 'hl', hl: 'hr', vt: 'vb', vb: 'vt' }

/** Pixel position kept within reach of the plot, so far-out polygon vertices draw cleanly. */
const near = (p: Pt, m: Mapper): Pt => {
  const { x, y, w, h } = m.box
  const c = (v: number, lo: number, hi: number) => Math.min(hi + 2000, Math.max(lo - 2000, v))
  return [c(p[0], x, x + w), c(p[1], y, y + h)]
}

/** Small outward chevron just inside the frame, marking an open side. */
function chevron(side: GateSide, along: number, m: Mapper, color: string, key: string) {
  const { x, y, w, h } = m.box
  // Clear of the 4 px off-scale markers that run along the frame.
  const d = 5
  const [i, o] = [16, 10]
  const path =
    side === 'w'
      ? `M${x + i},${along - d}L${x + o},${along}L${x + i},${along + d}`
      : side === 'e'
        ? `M${x + w - i},${along - d}L${x + w - o},${along}L${x + w - i},${along + d}`
        : side === 's'
          ? `M${along - d},${y + h - i}L${along},${y + h - o}L${along + d},${y + h - i}`
          : `M${along - d},${y + i}L${along},${y + o}L${along + d},${y + i}`
  return (
    <path
      key={key}
      d={path}
      className="fs-g-openmark"
      stroke={color}
      data-testid="open-side"
      data-side={side}
      style={{ pointerEvents: 'visibleStroke' }}
    >
      <title>open: no limit</title>
    </path>
  )
}

export function GateLayer(props: GateLayerProps) {
  const { m, gates, tool, selectedId, host } = props
  const P = useRef(props)
  P.current = props
  /**
   * Whether a gate drawn or dragged onto the end of the scale runs on beyond the axis at once
   * (FlowJo style). Off by default: it stays at the axis, and the Inspector offers to include the
   * events beyond it.
   */
  const autoOpen = useSettings((s) => s.edgeGates) === 'open'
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
  /** Sides in the open-ended snap zone during a drag (drives the hint and the zone highlight). */
  const [snapping, setSnapping] = useState<GateSide[] | null>(null)
  /** A pan drag is under way (grabbing cursor). */
  const [panning, setPanning] = useState(false)
  const panRaf = useRef(0)
  const magnetRaf = useRef(0)
  const clipId = `fs-gclip-${useId().replace(/[^\w-]/g, '')}`
  const descId = `${clipId}-desc`

  const { onEdit } = props
  const flush = () => {
    raf.current = 0
    const l = latest.current
    latest.current = null
    if (l) onEdit(l.updates, l.key)
  }
  const schedule = (updates: EditUpdate[], key: string) => {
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

  /** The gates as they were when the pointer went down (a cancelled drag puts them back). */
  const before = useRef<Map<string, GateDoc>>(new Map())
  // Resizing the window mid-gesture moves the plot under a still pointer: the gesture would jump
  // to wherever the pointer now is. Cancel it instead and put the gate back.
  useEffect(() => {
    const onResize = () => {
      const g = gesture.current
      if (!g) return
      gesture.current = null
      if (raf.current) cancelAnimationFrame(raf.current)
      raf.current = 0
      latest.current = null
      setDraw(null)
      setSnapping(null)
      const ids =
        g.kind === 'move' ? [g.gateId] : g.kind === 'quad' || g.kind === 'qtilt' ? g.ids : []
      const now = new Map(P.current.gates.map((x) => [x.id, x]))
      const back: EditUpdate[] = []
      for (const id of ids) {
        const was = before.current.get(id)
        const cur = now.get(id)
        if (
          !was ||
          !cur ||
          JSON.stringify([was.shape, was.quadTilt]) === JSON.stringify([cur.shape, cur.quadTilt])
        )
          continue
        back.push({
          id,
          shape: was.shape,
          ...(was.quadId ? { quadTilt: was.quadTilt ?? null } : {}),
        })
      }
      if (back.length > 0 && 'key' in g) P.current.onEdit(back, g.key)
      if (g.kind === 'label') setOffsets((o) => ({ ...o, [g.gateId]: g.start }))
      if (g.kind !== 'click')
        P.current.onSay?.('The window was resized during the drag: the gesture was cancelled')
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [setOffsets])

  // Delete while a gate is being dragged is ignored: finish or cancel (Esc) the drag first.
  useEffect(() => {
    const guard = (e: KeyboardEvent) => {
      const k = gesture.current?.kind
      if ((e.key === 'Delete' || e.key === 'Backspace') && (k === 'move' || k === 'quad')) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    window.addEventListener('keydown', guard, true)
    return () => window.removeEventListener('keydown', guard, true)
  }, [])

  // Leaving the polygon tool (or pressing Esc) discards a half-drawn polygon.
  useEffect(() => {
    if (tool !== 'polygon') setPoly({ pts: [], hover: null })
    if (tool !== 'magnetic') setMagnet(null)
  }, [tool])

  const closePoly = useCallback((pts: Pt[], sticky: boolean) => {
    const { m: mm, full: f } = P.current
    if (pts.length >= 3)
      P.current.onCreate(
        {
          kind: 'polygon',
          points:
            settings().edgeGates === 'open'
              ? extendPolygon(pts, mm, f ?? NO_EXTENT)
              : snapPolygonToAxis(pts, mm, f ?? NO_EXTENT),
        },
        sticky,
      )
    setPoly({ pts: [], hover: null })
  }, [])

  // Whether a drag, a drawing rectangle or a half-drawn polygon is under way here.
  const busyRef = useRef(false)
  busyRef.current = !!draw || poly.pts.length > 0
  useEffect(() => {
    const f = () => !!gesture.current || busyRef.current
    layerBusy.add(f)
    return () => void layerBusy.delete(f)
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
        // A grid has several layers hearing the same key: decide once per press.
        let d = escDecision.get(e)
        if (!d) {
          const sel = !!P.current.selectedId || !!P.current.selectedIds?.size
          const busy = [...layerBusy].some((f) => f())
          d = { clear: sel && !busy && !modalOpen(), done: false }
          escDecision.set(e, d)
        }
        gesture.current = null
        setDraw(null)
        setPoly({ pts: [], hover: null })
        // Esc clears a gate selection first; the tool goes on the next press.
        if (d.clear) {
          if (!d.done) P.current.onSelect(null)
          d.done = true
          return
        }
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
  /** The cross of a quadrant gate; angles read in each axis' full width (as the Inspector's do). */
  const geomOf = (g: GateDoc): QuadGeom | null => {
    const q = quadGeom(g)
    if (!q || g.quadTilt?.ux) return q
    const w = (a: [number, number] | null) => (a ? Math.abs(a[1] - a[0]) : 0)
    return { ...q, ux: w(props.full?.x ?? null) || 1, uy: w(props.full?.y ?? null) || 1 }
  }
  const quads = new Map<string, GateDoc[]>()
  const plain: GateDoc[] = []
  for (const g of gates) {
    if (g.quadId && geomOf(g)) {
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
      const s = list[0] ? geomOf(list[0]) : null
      if (!s) continue
      // A split point outside the plot is grabbed by its pinned handle and jumps to the pointer.
      const c = m.toPx([s.x, s.y])
      const pc = pin(c)
      if (isPinned(c, pc) && Math.hypot(px - pc[0], py - pc[1]) <= PIN_TOL)
        return { qid, list, part: 'center' as const, split: s, pinned: true }
      // where a line crosses the frame, a handle turns it (the selected quadrant's handles)
      if (list.some(selected)) {
        for (const q of quadFrameHandles(s, m))
          if (Math.hypot(px - q.at[0], py - q.at[1]) <= TILT_TOL)
            return { qid, list, part: q.end, split: s, pinned: false }
      }
      if (quadTilted(s)) {
        // a tilted cross is picked along its arms and moves as one
        const ends = quadEnds(s, m)
        for (const end of ['hl', 'hr', 'vt', 'vb'] as const) {
          const q = ends[end]
          if (q && distToSegment([px, py], c, q).d <= HIT_TOLERANCE)
            return { qid, list, part: 'center' as const, split: s, pinned: false }
        }
        continue
      }
      const part = hitTestQuad(s, m, px, py)
      if (part) return { qid, list, part, split: s, pinned: false }
    }
    return null
  }

  // ---------- handles outside the plot ----------
  const { box } = m
  // The axis limit is where the plot ends: a fitted linear axis can run below the scale's own start
  // (0), and a gate dragged to the edge of what is shown must reach that edge, not stop short of it.
  const full: FullExtent = props.full
    ? {
        x: spanUnion(props.full.x, m.xr),
        y: props.full.y ? spanUnion(props.full.y, m.yr) : null,
      }
    : NO_EXTENT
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
        // Vertices pushed beyond the axis (open stretches) have no handle.
        return s.points.flatMap((p, i) =>
          isFar(p[0]) || isFar(p[1])
            ? []
            : [
                {
                  key: `v${i}`,
                  hit: { part: 'vertex', index: i } as Hit,
                  at: m.toPx(p),
                  val: p,
                  round: true,
                },
              ],
        )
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
  /** Updates moving every gate of a quadrant group (straight or tilted) to a new centre. */
  const quadUpdates = (ids: string[], xs: number, ys: number): EditUpdate[] => {
    const members = gates.filter((x) => ids.includes(x.id))
    const first = members[0]
    const geom = first ? geomOf(first) : null
    if (!geom) return []
    return quadSetUpdates(members, { ...geom, x: xs, y: ys })
  }

  const hintTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(hintTimer.current), [])
  const clampToBox = (px: number, py: number): Pt => [
    Math.min(m.box.x + m.box.w, Math.max(m.box.x, px)),
    Math.min(m.box.y + m.box.h, Math.max(m.box.y, py)),
  ]

  const panTo = (g: Extract<Gesture, { kind: 'pan' }>, [px, py]: Pt) =>
    panRange(g.xr, g.yr, px - g.fromPx[0], py - g.fromPx[1], m.box.w, m.box.h)

  const onPointerDown = (e: RP) => {
    if (e.button !== 0) return
    before.current = new Map(gates.map((g) => [g.id, g]))
    const [px, py] = local(e)
    const val = m.toVal([px, py])
    const target = e.currentTarget
    if (tool === 'pan') {
      if (!props.onShowRange) return
      target.setPointerCapture(e.pointerId)
      gesture.current = {
        kind: 'pan',
        fromPx: [px, py],
        xr: [m.xr[0], m.xr[1]],
        yr: [m.yr[0], m.yr[1]],
      }
      setPanning(true)
      return
    }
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
        const arm = q.part !== 'center' && q.part !== 'hline' && q.part !== 'vline'
        // Shift on an arm's handle turns the whole line; elsewhere it edits the selection
        if (e.shiftKey && !arm) {
          props.onSelect(q.list[0]?.id ?? null, true)
          return
        }
        target.setPointerCapture(e.pointerId)
        if (!e.shiftKey) props.onSelect(q.list[0]?.id ?? null)
        if (q.part !== 'center' && q.part !== 'hline' && q.part !== 'vline') {
          gesture.current = {
            kind: 'qtilt',
            ids: q.list.map((g) => g.id),
            end: q.part,
            geom: q.split,
            key: `quad-tilt-${q.qid}-${Date.now()}`,
          }
          return
        }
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
        // a Shift+click that misses every gate leaves the selection alone
        if (!e.shiftKey) props.onSelect(null)
        return
      }
      const { gate, hit } = picked
      if (e.shiftKey) {
        // Shift+click only edits the selection; it never starts a drag
        props.onSelect(gate.id, true)
        return
      }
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
      // A vertex clicked outside the frame lands on its edge (open-ended when that is the full extent).
      const [cx, cy] = clampToBox(px, py)
      if (cx !== px || cy !== py) {
        const v = m.toVal([cx, cy])
        if (autoOpen) {
          const sides = ALL_SIDES.filter((sd) =>
            opensAt(sd, sd === 'w' || sd === 'e' ? v[0] : v[1], m, full),
          )
          clearTimeout(hintTimer.current)
          setSnapping(sides)
          hintTimer.current = setTimeout(() => setSnapping(null), 2500)
        }
        const first0 = poly.pts[0]
        const closing0 =
          poly.pts.length >= 3 &&
          first0 &&
          Math.hypot(m.px(first0[0]) - cx, m.py(first0[1]) - cy) <= 8
        if (closing0) closePoly(poly.pts, e.shiftKey)
        else setPoly((st) => ({ pts: [...st.pts, v], hover: v }))
        return
      }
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
    if (g?.kind === 'pan') {
      // at most one view change per frame
      cancelAnimationFrame(panRaf.current)
      panRaf.current = requestAnimationFrame(() => {
        const r = panTo(g, [px, py])
        P.current.onShowRange?.(r.x, P.current.histogram ? null : r.y)
      })
      return
    }
    if (!g) {
      if (tool === 'polygon' && poly.pts.length > 0) {
        const hv = m.toVal(clampToBox(px, py))
        setPoly((s) => ({ ...s, hover: hv }))
      }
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
            q.part === 'center'
              ? 'move'
              : q.part === 'vline'
                ? 'col-resize'
                : q.part === 'hline'
                  ? 'row-resize'
                  : 'grab',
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
      // A dragged body keeps a part inside and ellipse handles stop a little past the plot edge, so
      // a gate can't be lost off the plot. Sides and vertices follow the pointer past a zoomed edge.
      let to = val
      // Gates staying at the axis: sides and vertices stop at the plot frame. The frame can be tighter
      // than the scale (a fitted fluorescence axis), and a gate must not run off to the far limit.
      const free = autoOpen && g.hit.part !== 'body' && g.hit.part !== 'handle'
      if (g.hit.part === 'body') to = clampBodyDrag(g.start, g.from, val, m.xr, m.yr)
      else if (!autoOpen && g.hit.part !== 'handle') {
        const [xl, xh] = ordered(m.xr)
        const [yl, yh] = ordered(m.yr)
        to = [Math.min(xh, Math.max(xl, val[0])), Math.min(yh, Math.max(yl, val[1]))]
      } else if (g.anchor && !free) {
        const off: Pt = [g.anchor[0] - g.from[0], g.anchor[1] - g.from[1]]
        const c = clampToView([val[0] + off[0], val[1] + off[1]], m.xr, m.yr)
        to = [c[0] - off[0], c[1] - off[1]]
      }
      // A side dragged to the scale's full extent opens; dragged back in it gets a value again.
      const moved = dragShape(g.start, g.hit, g.from, to)
      const sides = sidesOfHit(g.hit)
      let shape: Shape
      if (autoOpen) {
        shape = openAtEdges(moved, m, full, sides)
        if (shape.kind === 'polygon' && g.hit.part === 'vertex')
          shape = {
            kind: 'polygon',
            points: extendPolygon(shape.points, m, full),
          }
      } else {
        const vertex = g.hit.part === 'vertex' && moved.kind === 'polygon' ? g.hit.index : undefined
        shape = clampAtAxis(snapToAxis(moved, m, full, sides), full, sides, vertex)
        // a vertex let go next to the frame ends at the axis limit, like a rectangle's side
        if (shape.kind === 'polygon' && vertex !== undefined)
          shape = { kind: 'polygon', points: snapPolygonToAxis(shape.points, m, full, vertex) }
        // a gate already run on beyond the axis keeps its open stretch straight
        if (shape.kind === 'polygon' && vertex !== undefined)
          shape = { kind: 'polygon', points: alignOpenStretch(shape.points, vertex) }
      }
      const now = openSides(shape).filter((s) => sides.includes(s))
      setSnapping(g.hit.part === 'body' ? null : now)
      schedule([{ id: g.gateId, shape }], g.key)
    } else if (g.kind === 'qtilt') {
      const val2 = m.toVal(clampToBox(px, py))
      // only the dragged arm turns, from the centre to the edge; Shift turns the whole line
      const a = tiltAtPoint(g.end, g.geom, val2)
      let next = withArm(g.geom, g.end, a)
      if (e.shiftKey) {
        const other = OPPOSITE[g.end]
        next = withArm(next, other, clampArm(other, a, next))
      }
      const members = gates.filter((x2) => g.ids.includes(x2.id))
      schedule(quadSetUpdates(members, next), g.key)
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
      // gates stay at the axis: the drawn box stops at the frame however far the pointer goes
      const p1 = autoOpen ? val : m.toVal(clampToBox(px, py))
      setDraw({ tool: g.tool, p0: g.p0, p1 })
      if (autoOpen) {
        const d = drawnShape(g.tool, g.p0, val)
        setSnapping(d.kind === 'ellipse' ? [] : openSides(openAtEdges(d, m, full, ALL_SIDES)))
      }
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
    setSnapping(null)
    if (!g) return
    if (g.kind === 'pan') {
      setPanning(false)
      cancelAnimationFrame(panRaf.current)
      const r = panTo(g, local(e))
      props.onShowRange?.(r.x, props.histogram ? null : r.y)
      return
    }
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
      if (shape)
        props.onCreate(
          autoOpen ? { kind: 'polygon', points: extendPolygon(shape.points, m, full) } : shape,
          e.shiftKey,
        )
      return
    }
    if (g.kind === 'draw') {
      const [px, py] = local(e)
      const p1 = m.toVal(autoOpen ? [px, py] : clampToBox(px, py))
      const dx = Math.abs(m.px(p1[0]) - m.px(g.p0[0]))
      const dy = Math.abs(m.py(p1[1]) - m.py(g.p0[1]))
      setDraw(null)
      const big = g.tool === 'range' ? dx >= MIN_DRAG_PX : dx >= MIN_DRAG_PX && dy >= MIN_DRAG_PX
      if (!big) return
      // Drawn to the scale's full extent (or past it): with FlowJo-style edge gates that side is
      // open-ended; otherwise it stops at the axis limit. Past the edge of a zoomed view the side
      // keeps the value under the pointer.
      const drawn = drawnShape(g.tool, g.p0, p1)
      props.onCreate(
        autoOpen
          ? openAtEdges(drawn, m, full, ALL_SIDES)
          : clampAtAxis(snapToAxis(drawn, m, full, ALL_SIDES), full, ALL_SIDES),
        e.shiftKey,
      )
    }
  }

  // Keyboard: Enter makes a default gate in the middle of the view; arrows move the selected gate.
  const onKeyDown = (e: ReactKeyboardEvent<SVGRectElement>) => {
    // a half-drawn polygon closes on Enter (the window listener)
    if (
      e.key === 'Enter' &&
      tool !== 'select' &&
      tool !== 'pan' &&
      !(tool === 'polygon' && poly.pts.length > 0)
    ) {
      e.preventDefault()
      if (props.histogram && tool !== 'range') {
        props.onSay?.('On a histogram only the Range tool makes a gate')
        return
      }
      const p0 = m.toVal([box.x + box.w / 3, box.y + (box.h * 2) / 3])
      const p1 = m.toVal([box.x + (box.w * 2) / 3, box.y + box.h / 3])
      if (tool === 'quadrant') {
        // centred between the populations (the middle of the view until known)
        const c = props.median?.() ?? m.toVal([box.x + box.w / 2, box.y + box.h / 2])
        props.onCreateQuad(c[0], c[1], false)
        return
      }
      if (tool === 'polygon') {
        // a square over the central half of the view
        const q = (fx: number, fy: number) => m.toVal([box.x + box.w * fx, box.y + box.h * fy])
        props.onCreate(
          { kind: 'polygon', points: [q(0.25, 0.75), q(0.75, 0.75), q(0.75, 0.25), q(0.25, 0.25)] },
          false,
        )
        return
      }
      if (tool === 'magnetic') {
        // snapped round the densest population, else a rectangle as the Rectangle tool makes
        const c = props.keyMagnetic ? null : props.median?.()
        const shape = props.keyMagnetic?.() ?? (c ? props.magnetic(c) : null)
        props.onCreate(shape ?? rectFromDrag(p0, p1), false)
        return
      }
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
    const step = e.shiftKey ? 20 : 2
    const c: Pt = [box.x + box.w / 2, box.y + box.h / 2]
    const from = m.toVal(c)
    const to = m.toVal([c[0] + d[0] * step, c[1] + d[1] * step])
    const delta: Pt = [to[0] - from[0], props.histogram ? 0 : to[1] - from[1]]
    if (multiSel) {
      // Every selected gate on this plot moves by the same step; a quadrant moves once.
      const key = `nudge-multi-${[...multiSel].sort().join(',')}`
      const updates: EditUpdate[] = []
      const doneQuads = new Set<string>()
      for (const g of gates) {
        if (!multiSel.has(g.id) || g.shape.kind === 'boolean') continue
        const qs = geomOf(g)
        if (g.quadId && qs) {
          if (doneQuads.has(g.quadId)) continue
          doneQuads.add(g.quadId)
          const ids = gates.filter((x) => x.quadId === g.quadId).map((x) => x.id)
          updates.push(...quadUpdates(ids, qs.x + delta[0], qs.y + delta[1]))
        } else
          updates.push({ id: g.id, shape: dragShape(g.shape, { part: 'body' }, [0, 0], delta) })
      }
      if (updates.length === 0) return
      e.preventDefault()
      onEdit(updates, key)
      return
    }
    const g = gates.find((x) => x.id === selectedId)
    if (!g || g.shape.kind === 'boolean') return
    e.preventDefault()
    const key = `nudge-${g.id}`
    const qs = geomOf(g)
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
    if (tool === 'polygon') {
      // The second click of a double-click added a vertex on top of the first: drop it, then close.
      const pts = poly.pts
      const last = pts[pts.length - 1]
      const prev = pts[pts.length - 2]
      const dup =
        last &&
        prev &&
        Math.hypot(m.px(last[0]) - m.px(prev[0]), m.py(last[1]) - m.py(prev[1])) <= 6
      const kept = dup ? pts.slice(0, -1) : pts
      if (kept.length >= 3) closePoly(kept, e.shiftKey)
      else if (dup) setPoly((s) => ({ ...s, pts: kept }))
      return
    }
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
  /** True while the multi-selection outline is drawn (shapes there are not gates themselves). */
  let ringPass = false
  const stroke = (g: GateDoc) => g.color ?? 'var(--fs-accent)'
  const multiSel = (props.selectedIds?.size ?? 0) > 1 ? props.selectedIds : undefined
  const selected = (g: GateDoc) => g.id === selectedId || !!multiSel?.has(g.id)

  // Gates with nothing inside the window: listed in a chip that brings them back.
  const offList: { id: string; name: string; ids: string[]; shape: Shape }[] = []
  for (const g of plain)
    if (outsideView(g.shape, m.xr, m.yr))
      offList.push({ id: g.id, name: g.name, ids: [g.id], shape: g.shape })
  for (const [qid, list] of quads) {
    const s = list[0] ? geomOf(list[0]) : null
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

  /** Each quadrant cross in pixels: its lines (labels keep clear of them) and its handles. */
  type QuadPx = {
    geom: QuadGeom
    c: Pt
    tilted: boolean
    sel: boolean
    segs: [Pt, Pt][]
    handles: { end: QuadEnd; at: Pt }[]
  }
  const quadPx = new Map<string, QuadPx>()
  for (const [qid, list] of quads) {
    const geom = list[0] ? geomOf(list[0]) : null
    if (!geom) continue
    const c: Pt = [m.px(geom.x), m.py(geom.y)]
    const tilted = quadTilted(geom)
    const sel = list.some(selected)
    const { x, y, w, h } = m.box
    const ends = quadEnds(geom, m)
    const segs: [Pt, Pt][] = tilted
      ? (['hl', 'hr', 'vt', 'vb'] as const).flatMap((end) => {
          const q = ends[end]
          return q ? [[c, q] as [Pt, Pt]] : []
        })
      : [
          [
            [c[0], y],
            [c[0], y + h],
          ],
          [
            [x, c[1]],
            [x + w, c[1]],
          ],
        ]
    const handles = sel || tilted ? quadFrameHandles(geom, m) : []
    quadPx.set(qid, { geom, c, tilted, sel, segs, handles })
  }

  /** The shape whose pixel bounds place a gate's label: far-out vertices and open sides left out. */
  const anchorShapeOf = (g: GateDoc): Shape => {
    const s = g.shape
    // An open rect is labelled like a closed one (not in a corner, as quadrants are).
    return s.kind === 'polygon'
      ? { kind: 'polygon', points: s.points.filter((p) => !isFar(p[0]) && !isFar(p[1])) }
      : s.kind === 'rect'
        ? closeSides(s, m, ALL_SIDES)
        : s
  }
  /** Pixel width of a gate: what its label should fit. */
  const gateWidth = (s: Shape): number => {
    const span = (xs: number[]) => (xs.length > 0 ? Math.max(...xs) - Math.min(...xs) : 0)
    switch (s.kind) {
      case 'rect': {
        const r = resolveRect(s, m)
        return Math.abs(m.px(r.x1) - m.px(r.x0))
      }
      case 'range':
        return Math.abs(m.px(s.x[1] ?? m.xr[1]) - m.px(s.x[0] ?? m.xr[0]))
      case 'polygon':
        return span(s.points.map((p) => m.px(p[0])))
      case 'ellipse':
        return span(ellipsePolygon(s, 24).map((p) => m.px(p[0])))
      case 'boolean':
        return 0
    }
  }
  const pctOf = (g: GateDoc) => fmtPct(props.counts?.[g.id], props.parentCount)
  /** The plot's text alternative: what it shows and each gate on it with its count and %. */
  const plotSummary = () => {
    const shown = gates.filter((g) => g.shape.kind !== 'boolean')
    const list = shown.map((g) => {
      const n = props.counts?.[g.id]
      return n === undefined ? g.name : `${g.name} ${fmtCount(n)} (${pctOf(g)})`
    })
    const head = props.summary ?? props.label ?? 'Plot'
    return `${head}. ${list.length ? `Gates shown: ${list.join('; ')}.` : 'No gates shown.'}`
  }
  const { x: bx, y: by, w: bw, h: bh } = m.box
  // Where each label goes: its text (a long name is shortened in the middle to the gate's width,
  // a quadrant's to the room its lines leave in its corner), centre x and baseline y.
  type Placed = { text: string; full: string; x: number; y: number; w: number }
  const placed = new Map<string, Placed>()
  const boxes: LabelBox[] = []
  // A shortened label never reads as another one on the plot: not another gate's name, nor a
  // label already placed.
  const names = new Set(gates.map((g) => g.name))
  const texts = new Set<string>()
  // The room in a quadrant's corner, the smallest of its four: its labels are shortened alike, so
  // one cross never reads "Hel− Fox+" in one corner and "Helios+ FoxP3+" in the next.
  const quadRoom = new Map<string, number>()
  for (const g of gates) {
    const q = g.quadId ? quadPx.get(g.quadId) : undefined
    if (!q || !g.quadId || offView.has(g.id) || offView.has(g.quadId)) continue
    const part = g.quadTilt?.part ?? quadPartOfRect(g.shape)
    if (!part) continue
    const left = part.endsWith('l')
    const y = part.startsWith('u') ? by + 14 : by + bh - 8
    const from = left ? bx + 6 : bx + bw - 6
    const room = freeWidth({ y0: y - 11, y1: y + 3 }, from, left ? 1 : -1, q.segs, bw - 12, 10)
    quadRoom.set(g.quadId, Math.min(quadRoom.get(g.quadId) ?? room, room))
  }
  for (const g of gates) {
    if (offView.has(g.id) || (g.quadId && offView.has(g.quadId))) continue
    const shape = anchorShapeOf(g)
    if (shape.kind === 'polygon' && shape.points.length === 0) continue
    const q = g.quadId ? quadPx.get(g.quadId) : undefined
    // which corner a quadrant gate's label takes (a tilted one is a polygon; its part says)
    const part = q ? (g.quadTilt?.part ?? quadPartOfRect(g.shape)) : null
    const a: Pt | null = part
      ? [bx + bw / 2, part.startsWith('u') ? by + 14 : by + bh - 8]
      : labelAnchor(shape, m)
    if (!a) continue
    const pct = pctOf(g)
    const full = `${g.name}  ${pct}`
    const taken = (s: string) => s !== g.name && (names.has(s) || texts.has(s))
    let text: string
    let x: number
    if (q && part) {
      // in its corner, aligned to the frame's edge, clear of the lines of the cross
      const left = part.endsWith('l')
      const from = left ? bx + 6 : bx + bw - 6
      // a wide gap from the lines, so the labels either side of one never run together
      const band = { y0: a[1] - 11, y1: a[1] + 3 }
      const own = freeWidth(band, from, left ? 1 : -1, q.segs, bw - 12, 10)
      const room = Math.min(own, (g.quadId ? quadRoom.get(g.quadId) : undefined) ?? own)
      text = fitLabel(markerSigned(g.name), pct, room, 5, taken)
      const w = labelWidth(`${text}  ${pct}`)
      x = left ? from + w / 2 : from - w / 2
    } else {
      // as wide as the free stretch around it (its gate's width at least), so it never runs over
      // another gate but is not cut where nothing else is drawn
      const others = gates.flatMap((o) => {
        if (o.id === g.id || o.shape.kind === 'boolean' || offView.has(o.id)) return []
        const b = shapeBoxPx(anchorShapeOf(o), m)
        // with the room its own label takes above it
        return b ? [{ ...b, y0: b.y0 - 16 }] : []
      })
      const [lo, hi] = freeSpan(a[0], { y0: a[1] - 11, y1: a[1] + 3 }, bx + 4, bx + bw - 4, others)
      const room = Math.max(gateWidth(shape), hi - lo)
      const signed = markerSigned(g.name)
      text = fitLabel(signed, pct, room, 5, taken)
      // never cut away its start ("25+ …" for "CD25+ CD127int"): cut from the end instead
      if (!keepsStart(text, signed)) {
        const chars = Math.floor((room - 4) / LABEL_CHAR_PX) - pct.length - 2
        text = startCut(signed, (t) => textUnits(t) <= chars, 5)
      }
      const w = labelWidth(`${text}  ${pct}`)
      x = w <= hi - lo ? Math.min(hi - w / 2, Math.max(lo + w / 2, a[0])) : a[0]
    }
    texts.add(text)
    const shown = `${text}  ${pct}`
    const w = labelWidth(shown)
    const off = offsets[g.id]
    // The whole label stays inside the frame (clear of the edge markers along it).
    const half = w / 2 + 4
    const xc = Math.min(bx + bw - half, Math.max(bx + half, x + (off?.[0] ?? 0)))
    placed.set(g.id, { text: shown, full, x: xc, y: a[1], w })
    if (!off) boxes.push({ id: g.id, x: xc, y: a[1] - 5.75, w, h: 13.5 })
  }
  // Labels that would overlap are pushed apart vertically (hand-placed labels stay where they
  // are), then off the handles they would cover: those of the selected gate, and a quadrant's
  // centre and tilt handles.
  const nudge = nudgeLabels(boxes, by + 10, by + bh - 2)
  // Handles every label keeps clear of: the selected gate's (whichever gate the label is of)
  // and, for a quadrant's own labels, its centre and tilt handles.
  const selGate = selectedId && !multiSel ? gates.find((g) => g.id === selectedId) : undefined
  const selPts: Pt[] = selGate && !selGate.quadId ? handlesOf(selGate).map((h) => pin(h.at)) : []
  const quadPts = (g: GateDoc): Pt[] => {
    const q = g.quadId ? quadPx.get(g.quadId) : undefined
    return q ? [pin(q.c), ...q.handles.map((h) => h.at)] : []
  }
  const shift = new Map<string, number>()
  for (const g of gates) {
    const p = placed.get(g.id)
    if (!p || offsets[g.id]) continue
    let dy = nudge[g.id] ?? 0
    // the text: from 12.5 above the baseline (raised signs) to 1 below
    const box = { id: g.id, x: p.x, y: p.y - 5.75, w: p.w, h: 13.5 }
    const lo = by + 10
    const hi = by + bh - 2
    dy += clearOfHandles({ ...box, y: box.y + dy }, quadPts(g), 8, lo, hi)
    dy += clearOfHandles({ ...box, y: box.y + dy }, selPts, 4.5, lo, hi)
    shift.set(g.id, dy)
  }
  // A label that still meets another label, or the selected gate's edges or handles, goes to the
  // nearest clear spot above or below. Quadrant labels settle first; the rest move round them.
  const edgesOf = (gate: GateDoc | undefined): [Pt, Pt][] => {
    if (!gate || gate.quadId) return []
    const s = anchorShapeOf(gate)
    let pts: Pt[] = []
    if (s.kind === 'rect') {
      const r = resolveRect(s, m)
      const [L, R, T, B] = [m.px(r.x0), m.px(r.x1), m.py(r.y1), m.py(r.y0)]
      pts = [
        [L, T],
        [R, T],
        [R, B],
        [L, B],
      ]
    } else if (s.kind === 'polygon') pts = s.points.map((p) => m.toPx(p))
    else if (s.kind === 'ellipse') pts = ellipsePolygon(s, 48).map((p) => m.toPx(p))
    return pts.map((p, i) => [p, pts[(i + 1) % pts.length] as Pt])
  }
  const selSegs = edgesOf(selGate)
  // Lines a label keeps off when a spot near by allows: other gates' edges and quadrant lines.
  const edges = new Map(gates.map((g) => [g.id, edgesOf(g)]))
  const quadSegs = [...quadPx.values()].flatMap((q) => q.segs)
  const settled: LabelBox[] = []
  for (const g of gates) {
    const p = placed.get(g.id)
    const off = offsets[g.id]
    if (p && off) settled.push({ id: g.id, x: p.x, y: p.y + off[1] - 5.75, w: p.w, h: 13.5 })
  }
  const order = gates.filter((g) => placed.has(g.id) && !offsets[g.id])
  order.sort((a, b) => Number(!!b.quadId) - Number(!!a.quadId))
  for (const g of order) {
    const p = placed.get(g.id) as Placed
    const dy = shift.get(g.id) ?? 0
    const box = { id: g.id, x: p.x, y: p.y + dy - 5.75, w: p.w, h: 13.5 }
    const near = {
      boxes: settled,
      segments: g.id === selGate?.id ? [] : selSegs,
      pts: [...selPts, ...quadPts(g)],
      r: 5,
      soft: [
        ...quadSegs,
        // its own gate's too, so a label above its gate is not moved into it
        ...gates.flatMap((o) =>
          o.id === selGate?.id && o.id !== g.id ? [] : (edges.get(o.id) ?? []),
        ),
      ],
    }
    const more = freeSpot(box, near, by + 2, by + bh)
    shift.set(g.id, dy + more)
    settled.push({ ...box, y: box.y + more })
  }
  const label = (g: GateDoc) => {
    const p = placed.get(g.id)
    if (!p) return null
    const off = offsets[g.id] ?? [0, shift.get(g.id) ?? 0]
    const y = p.y + off[1]
    return (
      <g key={`l-${g.id}`}>
        {/* a chip behind the text, so the label reads over dense events */}
        <rect
          className="fs-g-labelchip"
          data-selected={selected(g) || undefined}
          x={p.x - p.w / 2 - 4}
          y={y - 13.5}
          width={p.w + 8}
          height={17}
          rx={4}
        />
        {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-driven label nudge on a canvas overlay; keyboard rename is F2 */}
        <text
          x={p.x}
          y={y}
          textAnchor="middle"
          className="fs-g-gatelabel"
          data-gate-label={g.id}
          // Drawing tools go through labels to the plot.
          style={{ cursor: 'grab', pointerEvents: tool === 'select' ? 'auto' : 'none' }}
          onPointerDown={(e) => {
            if (tool !== 'select' || e.button !== 0) return
            e.stopPropagation()
            props.onSelect(g.id, e.shiftKey)
            if (e.shiftKey) return
            rectRef.current?.setPointerCapture(e.pointerId)
            const [px, py] = local(e)
            gesture.current = { kind: 'label', gateId: g.id, start: off, fromPx: [px, py] }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation()
            props.onStartRename(g.id)
          }}
        >
          {p.text !== p.full && <title>{p.full}</title>}
          <SignedSvg text={p.text} />
        </text>
      </g>
    )
  }
  const common = (g: GateDoc) => ({
    stroke: stroke(g),
    strokeWidth: selected(g) ? 2.5 : 1.75,
    strokeDasharray: props.tailored.has(g.id) ? '5 3' : undefined,
    fill: stroke(g),
    fillOpacity: selected(g) ? 0.14 : 0.05,
    className: ringPass ? 'fs-g-ringshape' : 'fs-g-gate',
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
        <path
          d={arrow}
          className="fs-g-offarrow"
          data-testid="beyond-view"
          style={{
            fill: 'none',
            stroke: 'var(--fs-text-muted, #888)',
            strokeWidth: 1.4,
            strokeDasharray: '1 2',
            strokeLinecap: 'round',
            pointerEvents: 'visiblePainted',
          }}
        >
          <title>continues outside the view</title>
        </path>
        {shape}
      </g>
    )
  }

  /** Open sides: a dashed line on the frame and an outward chevron (events beyond are included). */
  const openRectSides = (g: GateDoc, s: Shape, L: number, R: number, T: number, B: number) => {
    const os = openSides(s)
    if (os.length === 0) return null
    const [x0, x1, y0, y1] = [Math.min(L, R), Math.max(L, R), Math.min(T, B), Math.max(T, B)]
    const line: Record<GateSide, [number, number, number, number]> = {
      w: [x0, y0, x0, y1],
      e: [x1, y0, x1, y1],
      n: [x0, y0, x1, y0],
      s: [x0, y1, x1, y1],
    }
    const midX = (Math.max(x0, m.box.x) + Math.min(x1, m.box.x + m.box.w)) / 2
    const midY = (Math.max(y0, m.box.y) + Math.min(y1, m.box.y + m.box.h)) / 2
    return (
      <g>
        <g clipPath={clip}>
          {os.map((side) => {
            const [ax, ay, bx, by] = line[side]
            return (
              <line
                key={side}
                x1={ax}
                y1={ay}
                x2={bx}
                y2={by}
                className="fs-g-openside"
                stroke={stroke(g)}
                strokeWidth={selected(g) ? 2.5 : 1.75}
              />
            )
          })}
        </g>
        {os.map((side) =>
          chevron(side, side === 'w' || side === 'e' ? midY : midX, m, stroke(g), `c-${side}`),
        )}
      </g>
    )
  }

  const drawGate = (g: GateDoc) => {
    const s = g.shape
    const sel = selected(g)
    const hs =
      sel && (!multiSel || g.id === selectedId)
        ? handlesOf(g).map((h) => handle(h.key, h.at, h.round))
        : null
    const lbl = label(g)
    switch (s.kind) {
      case 'rect': {
        const r = resolveRect(s, m)
        const L = m.px(r.x0)
        const R = m.px(r.x1)
        const T = m.py(r.y1)
        const B = m.py(r.y0)
        return (
          <g key={g.id} data-open={openSides(s).join('') || undefined}>
            <rect
              x={Math.min(L, R)}
              y={Math.min(T, B)}
              width={Math.abs(R - L)}
              height={Math.abs(B - T)}
              clipPath={clip}
              {...common(g)}
            />
            {openRectSides(g, s, L, R, T, B)}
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
          <g key={g.id} data-open={openSides(s).join('') || undefined}>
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
                strokeWidth={sel ? 2.5 : 1.75}
                className={s.x[0] === null ? 'fs-g-openside' : undefined}
              />
              <line
                x1={b}
                x2={b}
                y1={y}
                y2={y + h}
                stroke={stroke(g)}
                strokeWidth={sel ? 2.5 : 1.75}
                className={s.x[1] === null ? 'fs-g-openside' : undefined}
              />
            </g>
            {s.x[0] === null && chevron('w', y + h / 2, m, stroke(g), 'c-w')}
            {s.x[1] === null && chevron('e', y + h / 2, m, stroke(g), 'c-e')}
            {hs}
            {lbl}
          </g>
        )
      }
      case 'polygon': {
        const pts = s.points.map((p) => near(m.toPx(p), m))
        const open = s.points.some((p, i) => farEdge(p, at(s.points, (i + 1) % s.points.length)))
        return (
          <g key={g.id} data-open={open ? 'poly' : undefined}>
            <polygon
              points={pts.map((p) => p.join(',')).join(' ')}
              clipPath={clip}
              {...common(g)}
              {...(open ? { stroke: 'none' } : {})}
            />
            {open &&
              polygonOpenStretches(s.points).map(({ a, b, side }) => {
                // the open stretch on the frame: dashed, with an outward chevron like an open side
                const [ax, ay] = m.toPx(a)
                const [bx, by] = m.toPx(b)
                const horiz = side === 'w' || side === 'e'
                const along = horiz ? (ay + by) / 2 : (ax + bx) / 2
                const lo = horiz ? m.box.y : m.box.x
                const hi = lo + (horiz ? m.box.h : m.box.w)
                return (
                  <g key={`o-${side}-${ax}-${ay}`}>
                    <line
                      x1={ax}
                      y1={ay}
                      x2={bx}
                      y2={by}
                      clipPath={clip}
                      className="fs-g-openside"
                      stroke={stroke(g)}
                      strokeWidth={sel ? 2.5 : 1.75}
                    />
                    {Math.abs(horiz ? ay - by : ax - bx) >= 14 &&
                      along > lo + 8 &&
                      along < hi - 8 &&
                      chevron(side, along, m, stroke(g), `c-${side}`)}
                  </g>
                )
              })}
            {open && (
              <g clipPath={clip}>
                {pts.map((p, i) => {
                  const q = at(pts, (i + 1) % pts.length)
                  const far = farEdge(at(s.points, i), at(s.points, (i + 1) % s.points.length))
                  return (
                    <line
                      // biome-ignore lint/suspicious/noArrayIndexKey: edges are positional
                      key={i}
                      x1={p[0]}
                      y1={p[1]}
                      x2={q[0]}
                      y2={q[1]}
                      stroke={stroke(g)}
                      strokeWidth={sel ? 2.5 : 1.75}
                      className={far ? 'fs-g-openside' : undefined}
                      strokeDasharray={!far && props.tailored.has(g.id) ? '5 3' : undefined}
                    />
                  )
                })}
              </g>
            )}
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
    const qp = quadPx.get(qid)
    if (!qp) return null
    const { geom: s, tilted, sel } = qp
    const [cx, cy] = qp.c
    const { x, y, w, h } = m.box
    const col = list[0]?.color ?? 'var(--fs-accent)'
    const c = pin([cx, cy])
    const ends = quadEnds(s, m)
    // the first handle of each half keeps the half's test id; a second crossing gets "-2"
    const seen: Partial<Record<QuadEnd, number>> = {}
    return (
      <g key={qid}>
        <g clipPath={clip}>
          {tilted ? (
            (['hl', 'hr', 'vt', 'vb'] as const).map((end) => {
              const q = ends[end]
              return q ? (
                <line
                  key={end}
                  x1={cx}
                  y1={cy}
                  x2={q[0]}
                  y2={q[1]}
                  stroke={col}
                  strokeWidth={sel ? 2.5 : 1.75}
                />
              ) : null
            })
          ) : (
            <>
              <line x1={cx} x2={cx} y1={y} y2={y + h} stroke={col} strokeWidth={sel ? 2.5 : 1.75} />
              <line x1={x} x2={x + w} y1={cy} y2={cy} stroke={col} strokeWidth={sel ? 2.5 : 1.75} />
            </>
          )}
        </g>
        {qp.handles.map(({ end, at }) => {
          const n = (seen[end] ?? 0) + 1
          seen[end] = n
          const key = n === 1 ? end : `${end}-${n}`
          return (
            <g key={`tilt-${key}`} data-testid={`quad-tilt-handle-${key}`}>
              <title>Drag to turn this arm (drag back to straight to straighten it)</title>
              <circle
                cx={at[0]}
                cy={at[1]}
                r={sel ? 5.5 : 3.5}
                className="fs-g-handle fs-g-tilt-handle"
                style={{ stroke: col }}
              />
            </g>
          )
        })}
        {isPinned([cx, cy], c) ? (
          handle('c', [cx, cy], true)
        ) : (
          <circle cx={cx} cy={cy} r={sel ? 5 : 3.5} className="fs-g-handle" />
        )}
        {list.map(label)}
      </g>
    )
  }

  const bringIn = (o: (typeof offList)[number]) => {
    const [dx, dy] = intoViewOffset(o.shape, m.xr, m.yr)
    const key = `bring-${o.id}-${Date.now()}`
    const first = gates.find((g) => g.id === o.ids[0])
    if (!first) return
    const qs = geomOf(first)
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
      if (draw.tool === 'ellipse') {
        const x = Math.min(a[0], b[0])
        const y = Math.min(a[1], b[1])
        const w = Math.abs(b[0] - a[0])
        const h = Math.abs(b[1] - a[1])
        return (
          <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} className="fs-g-draft" />
        )
      }
      // The draft shows what release would make: open sides run to the frame.
      const drawn = drawnShape(draw.tool, draw.p0, draw.p1)
      const d = autoOpen
        ? openAtEdges(drawn, m, full, ALL_SIDES)
        : clampAtAxis(snapToAxis(drawn, m, full, ALL_SIDES), full, ALL_SIDES)
      const [lo, hi] = d.kind === 'range' || d.kind === 'rect' ? d.x : [null, null]
      const L = lo === null ? m.box.x : m.px(lo)
      const R = hi === null ? m.box.x + m.box.w : m.px(hi)
      let T = m.box.y
      let B = m.box.y + m.box.h
      if (d.kind === 'rect') {
        if (d.y[1] !== null) T = m.py(d.y[1])
        if (d.y[0] !== null) B = m.py(d.y[0])
      }
      return (
        <rect
          x={Math.min(L, R)}
          y={Math.min(T, B)}
          width={Math.abs(R - L)}
          height={Math.abs(B - T)}
          className="fs-g-draft"
          data-testid="gate-draft"
        />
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

  /** Snap zones along frame edges that are the scale's full extent, shown while dragging. */
  const snapZones = () => {
    if (snapping === null) return null
    const { x, y, w, h } = box
    return ALL_SIDES.flatMap((side) => {
      const line = snapLine(side, m, full)
      const ext = side === 'w' || side === 'e' ? full.x : full.y
      if (line === null || !ext) return []
      const horiz = side === 'w' || side === 'e'
      const edge = side === 'w' || side === 's' ? Math.min(...ext) : Math.max(...ext)
      const e = horiz ? m.px(edge) : m.py(edge)
      const l = horiz ? m.px(line) : m.py(line)
      // Only where the full extent is on screen: a zoomed edge has no zone.
      if (horiz ? e < x - 1 || e > x + w + 1 : e < y - 1 || e > y + h + 1) return []
      const [a, z] = [Math.min(e, l), Math.max(e, l)]
      return [
        <rect
          key={side}
          x={horiz ? a : x}
          y={horiz ? y : a}
          width={horiz ? Math.max(z - a, OPEN_SNAP_PX) : w}
          height={horiz ? h : Math.max(z - a, OPEN_SNAP_PX)}
          className="fs-g-snapzone"
          data-active={snapping.includes(side) ? '' : undefined}
          data-testid="open-snap-zone"
        />,
      ]
    })
  }
  const hint = snapping ? openHint(snapping) : null
  const drawTool = tool === 'rect' || tool === 'ellipse' || tool === 'range'
  const marginHit =
    (drawTool && (!props.histogram || tool === 'range')) || (tool === 'polygon' && !props.histogram)

  const renamingGate = props.renamingId ? gates.find((g) => g.id === props.renamingId) : undefined
  /** The rename box opens where the label is (hand offsets included). */
  const renameAt = ((): Pt | null => {
    if (!renamingGate) return null
    const p = placed.get(renamingGate.id)
    const off = offsets[renamingGate.id]
    if (p) return [p.x, p.y + (off?.[1] ?? shift.get(renamingGate.id) ?? 0)]
    const a = labelAnchor(renamingGate.shape, m)
    return a ? [a[0] + (off?.[0] ?? 0), a[1] + (off?.[1] ?? 0)] : null
  })()
  /**
   * A quadrant's name box sits inside its quadrant beside the label (below it in an upper corner,
   * above it in a lower one), clear of the label, the frame and the axis ticks.
   */
  const renameStyle = ((): CSSProperties | null => {
    if (!renameAt || !renamingGate) return null
    const part = renamingGate.quadId
      ? (renamingGate.quadTilt?.part ?? quadPartOfRect(renamingGate.shape))
      : null
    if (!part || offsets[renamingGate.id]) return { left: renameAt[0], top: renameAt[1] }
    const W = 130
    const H = 22
    const left = part.endsWith('l') ? bx + 6 : Math.max(bx + 6, bx + bw - 6 - W)
    const top = part.startsWith('u') ? renameAt[1] + 6 : renameAt[1] - 14 - H
    return { left, top, transform: 'none' }
  })()

  // a quadrant's box names that one quadrant: say which
  const renamePart = renamingGate?.quadId
    ? (renamingGate.quadTilt?.part ?? quadPartOfRect(renamingGate.shape))
    : null
  const renameWhere = renamePart
    ? `${renamePart[0] === 'u' ? 'upper' : 'lower'}-${renamePart[1] === 'l' ? 'left' : 'right'} quadrant`
    : null
  const renameLabel = renameWhere ? `Gate name: ${renameWhere}` : 'Gate name'

  /** Dashed accent outline over every gate of a multi-selection (no labels or handles). */
  const ring = () => {
    ringPass = true
    try {
      return (
        <g className="fs-g-ring" data-testid="multi-ring">
          {plain.filter(selected).map((g) => (
            <g key={g.id}>{drawGate(g)}</g>
          ))}
          {[...quads]
            .filter(([, list]) => list.some(selected))
            .map(([qid, list]) => (
              <g key={qid}>{drawQuad(qid, list)}</g>
            ))}
        </g>
      )
    } finally {
      ringPass = false
    }
  }

  return (
    <g>
      <desc id={descId} data-testid="plot-description">
        {plotSummary()}
      </desc>
      <defs>
        <clipPath id={clipId}>
          <rect x={m.box.x} y={m.box.y} width={m.box.w} height={m.box.h} />
        </clipPath>
      </defs>
      {marginHit && (
        // Drags may start in the axis margin: a side drawn from there is open-ended at the full extent.
        // Polygon clicks anywhere on the plot cell count (a vertex outside the frame goes to its edge).
        // biome-ignore lint/a11y/noStaticElementInteractions: pointer-driven canvas overlay; the plot rect has the keys
        <rect
          x={m.box.x - (tool === 'polygon' ? POLY_HIT_PX : MARGIN_HIT_PX)}
          y={m.box.y - (tool === 'polygon' ? POLY_HIT_PX : MARGIN_HIT_PX)}
          width={m.box.w + 2 * (tool === 'polygon' ? POLY_HIT_PX : MARGIN_HIT_PX)}
          height={m.box.h + 2 * (tool === 'polygon' ? POLY_HIT_PX : MARGIN_HIT_PX)}
          fill="transparent"
          data-testid="gate-hitmargin"
          data-tool={tool}
          style={{ cursor: 'crosshair', touchAction: 'none' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={onDoubleClick}
        />
      )}
      {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: focusable plot surface with its own keys (Enter makes a gate, arrows move it) */}
      <rect
        ref={rectRef}
        tabIndex={0}
        role="application"
        aria-label={props.label ?? 'Plot'}
        aria-describedby={descId}
        aria-roledescription="plot"
        onKeyDown={onKeyDown}
        // The plot is not text: copy / cut / paste here never reach the browser.
        onCopy={(e) => e.preventDefault()}
        onCut={(e) => e.preventDefault()}
        onPaste={(e) => e.preventDefault()}
        x={m.box.x}
        y={m.box.y}
        width={m.box.w}
        height={m.box.h}
        fill="transparent"
        className="fs-g-hitarea"
        data-testid={props.testId ?? 'gate-hitarea'}
        style={{
          cursor:
            tool === 'select'
              ? hoverCursor
              : tool === 'pan'
                ? panning
                  ? 'grabbing'
                  : 'grab'
                : 'crosshair',
          touchAction: 'none',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          gesture.current = null
          cancelAnimationFrame(panRaf.current)
          setPanning(false)
          setDraw(null)
          setSnapping(null)
        }}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      />
      <g style={{ pointerEvents: 'none' }}>
        {autoOpen && snapZones()}
        {plain.filter((g) => !selected(g)).map(drawGate)}
        {[...quads].map(([qid, list]) => drawQuad(qid, list))}
        {plain.filter(selected).map(drawGate)}
        {multiSel && ring()}
        <g clipPath={clip}>{preview()}</g>
      </g>
      {host &&
        offList.length > 0 &&
        createPortal(
          <div
            className="fs-g-offview"
            data-testid="offview-chip"
            // along the bottom of the plot, clear of the labels in the top corners
            style={{
              left: m.box.x + m.box.w / 2,
              top: m.box.y + m.box.h - 8,
              transform: 'translate(-50%, -100%)',
              maxWidth: m.box.w - 16,
            }}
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
        tool === 'polygon' &&
        poly.pts.length > 0 &&
        createPortal(
          <div
            className="fs-g-openhint"
            role="status"
            data-testid="poly-hint"
            style={{ left: m.box.x + m.box.w / 2, top: m.box.y + 6, maxWidth: m.box.w - 12 }}
          >
            Click to add points · double-click or Enter to close · Esc to cancel
          </div>,
          host,
        )}
      {host &&
        hint &&
        createPortal(
          <div
            className="fs-g-openhint"
            role="status"
            data-testid="open-hint"
            style={{ left: m.box.x + m.box.w / 2, top: m.box.y + m.box.h - 34 }}
          >
            {hint}
          </div>,
          host,
        )}
      {host &&
        renamingGate &&
        renameAt &&
        createPortal(
          <input
            className="fs-g-rename"
            // biome-ignore lint/a11y/noAutofocus: inline rename starts focused by design
            autoFocus
            aria-label={renameLabel}
            title={renameWhere ? `Names the ${renameWhere}; Tab moves to the next` : undefined}
            key={renamingGate.id}
            maxLength={NAME_MAX}
            defaultValue={renamingGate.name}
            style={renameStyle ?? undefined}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
              // An app shortcut (Ctrl+S, …) keeps the name typed so far and then runs; the text
              // field keeps its own undo, select-all and clipboard keys.
              if ((e.ctrlKey || e.metaKey) && e.key.length === 1 && !/^[zyacvx]$/i.test(e.key)) {
                props.onRename(renamingGate.id, e.currentTarget.value)
                return
              }
              e.stopPropagation()
              if (isToolKeyOverAutoName(e, renamingGate.name)) {
                // A tool key right after drawing (default name still selected, nothing typed) picks
                // the tool instead of renaming the gate; click the box or press Enter/F2 to name it.
                e.preventDefault()
                props.onRename(renamingGate.id, null)
                const plot = rectRef.current
                plot?.focus({ preventScroll: true })
                plot?.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true }))
                return
              }
              if (e.key === 'Enter' || e.key === 'Escape') {
                props.onRename(renamingGate.id, e.key === 'Enter' ? e.currentTarget.value : null)
                if (e.key === 'Escape') props.onSay?.(`Kept the name ${renamingGate.name}`)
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
