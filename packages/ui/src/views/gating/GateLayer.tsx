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
  type ReactNode,
  type MouseEvent as RME,
  type PointerEvent as RP,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { type GateTool, labelOffsetsAtom } from './atoms'
import { fmtPct, NAME_MAX } from './lib'

const MIN_DRAG_PX = 5

type Gesture =
  | { kind: 'move'; gateId: string; hit: Hit; start: Shape; from: Pt; key: string }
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
      const part = hitTestQuad(s, m, px, py)
      if (part) return { qid, list, part, split: s }
    }
    return null
  }

  const onPointerDown = (e: RP) => {
    if (e.button !== 0) return
    const [px, py] = local(e)
    const val = m.toVal([px, py])
    const target = e.currentTarget
    if (tool === 'select') {
      const q = pickQuad(px, py)
      if (q) {
        target.setPointerCapture(e.pointerId)
        props.onSelect(q.list[0]?.id ?? null)
        gesture.current = {
          kind: 'quad',
          ids: q.list.map((g) => g.id),
          part: q.part,
          start: q.split,
          from: val,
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
          start = insertVertex(gate.shape, hit.index, m.toVal(proj))
          props.onEdit([{ id: gate.id, shape: start }], key)
          h = { part: 'vertex', index: hit.index + 1 }
        }
      }
      target.setPointerCapture(e.pointerId)
      gesture.current = { kind: 'move', gateId: gate.id, hit: h, start, from: val, key }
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
      schedule([{ id: g.gateId, shape: dragShape(g.start, g.hit, g.from, val) }], g.key)
    } else if (g.kind === 'quad') {
      const dx = val[0] - g.from[0]
      const dy = val[1] - g.from[1]
      const xs = g.part === 'hline' ? g.start.x : g.start.x + dx
      const ys = g.part === 'vline' ? g.start.y : g.start.y + dy
      const updates = g.ids.flatMap((id) => {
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
      schedule(updates, g.key)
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
      props.onCreate(shape, e.shiftKey)
    }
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
  const handle = (key: string, x: number, y: number, round = false) =>
    round ? (
      <circle key={key} cx={x} cy={y} r={4.5} className="fs-g-handle" />
    ) : (
      <rect key={key} x={x - 4} y={y - 4} width={8} height={8} className="fs-g-handle" />
    )

  const drawGate = (g: GateDoc) => {
    const s = g.shape
    const sel = selected(g)
    switch (s.kind) {
      case 'rect': {
        const r = resolveRect(s, m)
        const L = m.px(r.x0)
        const R = m.px(r.x1)
        const T = m.py(r.y1)
        const B = m.py(r.y0)
        const hs: ReactNode[] = []
        if (sel) {
          const cs: [string, number, number, boolean][] = [
            ['ul', L, T, !r.open.w && !r.open.n],
            ['ur', R, T, !r.open.e && !r.open.n],
            ['lr', R, B, !r.open.e && !r.open.s],
            ['ll', L, B, !r.open.w && !r.open.s],
            ['n', (L + R) / 2, T, !r.open.n],
            ['e', R, (T + B) / 2, !r.open.e],
            ['s', (L + R) / 2, B, !r.open.s],
            ['w', L, (T + B) / 2, !r.open.w],
          ]
          for (const [k, x, y, ok] of cs) if (ok) hs.push(handle(k, x, y))
        }
        return (
          <g key={g.id}>
            <rect
              x={Math.min(L, R)}
              y={Math.min(T, B)}
              width={Math.abs(R - L)}
              height={Math.abs(B - T)}
              {...common(g)}
            />
            {hs}
            {label(g, labelAnchor(s, m))}
          </g>
        )
      }
      case 'range': {
        const a = m.px(s.x[0] ?? m.xr[0])
        const b = m.px(s.x[1] ?? m.xr[1])
        const { y, h } = m.box
        return (
          <g key={g.id}>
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
            {sel && s.x[0] !== null && handle('lo', a, y + h / 2)}
            {sel && s.x[1] !== null && handle('hi', b, y + h / 2)}
            {label(g, labelAnchor(s, m))}
          </g>
        )
      }
      case 'polygon': {
        const pts = s.points.map((p) => m.toPx(p))
        return (
          <g key={g.id}>
            <polygon points={pts.map((p) => p.join(',')).join(' ')} {...common(g)} />
            {sel && pts.map((p, i) => handle(`v${i}`, p[0], p[1], true))}
            {label(g, labelAnchor(s, m))}
          </g>
        )
      }
      case 'ellipse': {
        const pts = ellipsePolygon(s, 72).map((p) => m.toPx(p))
        const hd = ellipseHandles(s, m)
        return (
          <g key={g.id}>
            <polygon points={pts.map((p) => p.join(',')).join(' ')} {...common(g)} />
            {sel && (
              <>
                <line
                  x1={hd.rotFromPx[0]}
                  y1={hd.rotFromPx[1]}
                  x2={hd.rotPx[0]}
                  y2={hd.rotPx[1]}
                  stroke={stroke(g)}
                />
                {(['a+', 'a-', 'b+', 'b-'] as const).map((k) => {
                  const p = m.toPx(hd[k])
                  return handle(k, p[0], p[1])
                })}
                {handle('rot', hd.rotPx[0], hd.rotPx[1], true)}
              </>
            )}
            {label(g, labelAnchor(s, m))}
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
    return (
      <g key={qid}>
        <line x1={cx} x2={cx} y1={y} y2={y + h} stroke={col} strokeWidth={sel ? 2.4 : 1.6} />
        <line x1={x} x2={x + w} y1={cy} y2={cy} stroke={col} strokeWidth={sel ? 2.4 : 1.6} />
        <circle cx={cx} cy={cy} r={sel ? 5 : 3.5} className="fs-g-handle" />
        {list.map((g) => label(g, labelAnchor(g.shape, m)))}
      </g>
    )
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
      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-driven plot surface; gates are also reachable from the population tree and inspector */}
      <rect
        ref={rectRef}
        x={m.box.x}
        y={m.box.y}
        width={m.box.w}
        height={m.box.h}
        fill="transparent"
        className="fs-g-hitarea"
        data-testid="gate-hitarea"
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
        {preview()}
      </g>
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
              if (e.key === 'Enter') props.onRename(renamingGate.id, e.currentTarget.value)
              if (e.key === 'Escape') props.onRename(renamingGate.id, null)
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
