import {
  type LayoutItem,
  type LayoutSheet,
  newId,
  pageDims,
  type SampleDoc,
  scopeSamples,
  useWorkspace,
} from '@flowstate/state'
import { getDefaultStore, useAtom } from 'jotai'
import {
  type DragEvent,
  type PointerEvent as RPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { formatShortcut } from '../../commands/registry'
import type { RenderEnv } from '../../export'
import { rotateAttr } from '../../export/render'
import { useEngine } from '../../shell/EngineProvider'
import { ContextMenu, type MenuEntry } from '../gating/ContextMenu'
import {
  addItem,
  addItemAuto,
  addPlotsAcrossSamples,
  duplicateItems,
  hasCopiedItems,
  moveItemsTo,
  pasteItems,
  patchItem,
  removeItems,
  setItems,
  zOrder,
} from './actions'
import { acrossSamplesAtom, layoutSelectionAtom, layoutToolAtom, tickedInScope } from './atoms'
import { copyItemsWithImage } from './copyImage'
import {
  type AlignMode,
  align,
  angleToward,
  type Box,
  bounds,
  distribute,
  type GapGuide,
  type Guide,
  groupMin,
  type Handle,
  MIN_SIZE,
  resizeRotated,
  scaleBoxes,
  snapMove,
  snapResize,
} from './geometry'
import { lineItem, plotItemFor, plotTileSize } from './items'
import { useItemSvg } from './useRender'

export const POP_DRAG_MIME = 'application/x-flowstate-population'

const HANDLES: { h: Handle; cx: number; cy: number; cursor: string }[] = [
  { h: 'nw', cx: 0, cy: 0, cursor: 'nwse-resize' },
  { h: 'n', cx: 0.5, cy: 0, cursor: 'ns-resize' },
  { h: 'ne', cx: 1, cy: 0, cursor: 'nesw-resize' },
  { h: 'e', cx: 1, cy: 0.5, cursor: 'ew-resize' },
  { h: 'se', cx: 1, cy: 1, cursor: 'nwse-resize' },
  { h: 's', cx: 0.5, cy: 1, cursor: 'ns-resize' },
  { h: 'sw', cx: 0, cy: 1, cursor: 'nesw-resize' },
  { h: 'w', cx: 0, cy: 0.5, cursor: 'ew-resize' },
]

function ItemSvg({
  env,
  layout,
  item,
  iter,
}: {
  env: RenderEnv | null
  layout: LayoutSheet
  item: LayoutItem
  iter: string | null
}) {
  const { html, busy } = useItemSvg(env, layout, item, iter)
  return (
    <g
      transform={`translate(${item.x} ${item.y})${rotateAttr(item)}`}
      opacity={busy ? 0.55 : 1}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: markup comes from our own renderer, which escapes every user string
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

interface DragState {
  mode: 'move' | 'resize'
  handle: Handle | null
  startX: number
  startY: number
  boxes: Record<string, Box>
  /** Bounding box of `boxes` when the gesture began: what snaps, and what a resize scales. */
  bb: Box
  token: string
  /** Turn of the item being resized by one handle (0 when none): the resize follows its axes. */
  rot: number
}

const ITEM_TIP = 'Drag to move (Alt: no snapping). Right-click for copy, paste, duplicate and more.'
const HANDLE_TIP = 'Drag to resize (Shift: keep proportions, Alt: no snapping)'

const ALIGN_MENU: { mode: AlignMode; label: string }[] = [
  { mode: 'left', label: 'Align left' },
  { mode: 'center', label: 'Align centres' },
  { mode: 'right', label: 'Align right' },
  { mode: 'top', label: 'Align top' },
  { mode: 'middle', label: 'Align middles' },
  { mode: 'bottom', label: 'Align bottom' },
]

export function PageCanvas({
  layout,
  env,
  iter,
  zoom,
  sample,
}: {
  layout: LayoutSheet
  env: RenderEnv | null
  iter: string | null
  zoom: number
  sample: SampleDoc | undefined
}) {
  const engine = useEngine()
  const [selection, setSelection] = useAtom(layoutSelectionAtom)
  const [guides, setGuides] = useState<{ lines: Guide[]; gaps: GapGuide[] }>({
    lines: [],
    gaps: [],
  })
  const [marquee, setMarquee] = useState<Box | null>(null)
  const [menu, setMenu] = useState<{
    x: number
    y: number
    at: { x: number; y: number } | null
  } | null>(null)
  const [tool, setTool] = useAtom(layoutToolAtom)
  const [ghost, setGhost] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(
    null,
  )
  const drag = useRef<DragState | null>(null)
  const pending = useRef<number | null>(null)
  const last = useRef<{ boxes: Record<string, Box>; token: string } | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const page = pageDims(layout.page)
  const layoutRef = useRef(layout)
  const viewRef = useRef({ zoom, page })
  viewRef.current = { zoom, page }
  layoutRef.current = layout

  const commitBoxes = useCallback((boxes: Record<string, Box>, token: string) => {
    const l = layoutRef.current
    const items = l.items.map((it) => {
      const b = boxes[it.id]
      return b ? ({ ...it, x: b.x, y: b.y, w: b.w, h: b.h, placed: true } as LayoutItem) : it
    })
    setItems(l, items, token)
  }, [])

  /**
   * Canvas gestures take keyboard focus: a focused inspector field commits (on blur) before the
   * selection changes, and Delete, Ctrl+C/V/X/D/Z then act on the items, not on a page thumbnail
   * or a text field.
   */
  const takeFocus = () => {
    const a = document.activeElement
    if (a instanceof HTMLElement && a !== document.body) a.blur()
    const scroller = surface.current?.closest<HTMLElement>('[data-testid="layout-scroll"]')
    scroller?.focus({ preventScroll: true })
  }

  /** Start a move (of the selection) or a resize (of one item, or of the whole selection). */
  const begin = (
    e: RPointerEvent,
    item: LayoutItem | null,
    mode: 'move' | 'resize',
    handle: Handle | null,
  ) => {
    if (e.button !== 0) return
    e.stopPropagation()
    takeFocus()
    let sel = selection
    if (mode === 'move' && item) {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        sel = selection.includes(item.id)
          ? selection.filter((i) => i !== item.id)
          : [...selection, item.id]
        setSelection(sel)
        if (!sel.includes(item.id)) return
      } else if (!selection.includes(item.id)) {
        sel = [item.id]
        setSelection(sel)
      }
    }
    const ids = item && mode === 'resize' ? [item.id] : sel
    const boxes: Record<string, Box> = {}
    for (const it of layout.items)
      if (ids.includes(it.id) || it.id === item?.id)
        boxes[it.id] = { x: it.x, y: it.y, w: it.w, h: it.h }
    if (Object.keys(boxes).length === 0) return
    drag.current = {
      mode,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      boxes,
      bb: bounds(Object.values(boxes)),
      token: `layout-drag-${newId()}`,
      rot: mode === 'resize' && item ? (item.rotation ?? 0) : 0,
    }
    // Window-level listeners: WebKit retargets captured pointers on <button> differently, so do not rely on capture.
    e.preventDefault()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onMove = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const { zoom, page } = viewRef.current
    const dx = (e.clientX - d.startX) / zoom
    const dy = (e.clientY - d.startY) / zoom
    // Alt (Option) turns snapping off; snapping distance is in screen pixels at every zoom.
    const opts = { snap: !e.altKey, zoom }
    const moving = Object.keys(d.boxes)
    const others: Box[] = layoutRef.current.items
      .filter((i) => !moving.includes(i.id))
      .map((i) => ({ x: i.x, y: i.y, w: i.w, h: i.h }))
    let next: Record<string, Box> = {}
    if (d.mode === 'move') {
      const s = snapMove(d.bb, dx, dy, others, page, opts)
      setGuides({ lines: s.guides, gaps: s.gaps })
      const ddx = s.x - d.bb.x
      const ddy = s.y - d.bb.y
      for (const id of moving) {
        const b = d.boxes[id] as Box
        next[id] = { ...b, x: b.x + ddx, y: b.y + ddy }
      }
    } else if (d.handle && d.rot % 360 !== 0) {
      // a turned item resizes along its own axes, about the side opposite the handle
      const [id, b] = Object.entries(d.boxes)[0] ?? []
      if (id && b) next[id] = resizeRotated(b, d.rot, d.handle, dx, dy, MIN_SIZE, e.shiftKey)
      setGuides({ lines: [], gaps: [] })
    } else if (d.handle) {
      const r = snapResize(d.bb, d.handle, dx, dy, others, page, {
        ...opts,
        keepAspect: e.shiftKey,
        ...groupMin(Object.values(d.boxes), d.bb),
      })
      setGuides({ lines: r.guides, gaps: [] })
      next = scaleBoxes(d.boxes, d.bb, r.box)
    }
    last.current = { boxes: next, token: d.token }
    if (pending.current === null) {
      pending.current = requestAnimationFrame(() => {
        pending.current = null
        const l = last.current
        if (l && drag.current) commitBoxes(l.boxes, l.token)
      })
    }
  }

  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    if (pending.current !== null) {
      cancelAnimationFrame(pending.current)
      pending.current = null
    }
    // Commit the final position synchronously so the drag ends exactly where the pointer was.
    if (drag.current && last.current) commitBoxes(last.current.boxes, last.current.token)
    last.current = null
    drag.current = null
    setGuides({ lines: [], gaps: [] })
  }

  /** Draw a line or arrow: press where it starts, drag to where it ends (Shift: 15° steps). */
  const drawLine = (e: RPointerEvent, kind: 'arrow' | 'line') => {
    const rect = e.currentTarget.getBoundingClientRect()
    const z = viewRef.current.zoom
    const at = (ev: { clientX: number; clientY: number }) => ({
      x: (ev.clientX - rect.left) / z,
      y: (ev.clientY - rect.top) / z,
    })
    const a = at(e)
    const end = (ev: PointerEvent) => {
      const b = at(ev)
      let dx = b.x - a.x
      let dy = b.y - a.y
      if (ev.shiftKey) {
        const step = Math.PI / 12
        const ang = Math.round(Math.atan2(dy, dx) / step) * step
        const len = Math.hypot(dx, dy)
        dx = Math.cos(ang) * len
        dy = Math.sin(ang) * len
      }
      return { x: a.x + dx, y: a.y + dy }
    }
    const move = (ev: PointerEvent) => {
      const b = end(ev)
      setGhost({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      setGhost(null)
    }
    const up = (ev: PointerEvent) => {
      stop()
      const b = end(ev)
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      if (len < 8) return
      const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
      const item = lineItem(
        { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        len,
        angle,
        kind === 'arrow' ? 'end' : 'none',
      )
      addItem(layoutRef.current, item)
      setSelection([item.id])
      setTool('select')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
  }

  /** Turn one item by dragging the handle above it (Shift: 15° steps; snaps near 45° multiples). */
  const beginRotate = (e: RPointerEvent, item: LayoutItem) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    takeFocus()
    const token = `layout-rotate-${newId()}`
    const move = (ev: PointerEvent) => {
      const p = pagePos(ev)
      if (!p) return
      let a = angleToward(item, p.x, p.y)
      const near = Math.round(a / 45) * 45
      if (ev.shiftKey) a = Math.round(a / 15) * 15
      else if (Math.abs(a - near) < 3 && !ev.altKey) a = near
      patchItem(layoutRef.current, item.id, { rotation: Math.round((a % 360) * 10) / 10 }, token)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  /** Rubber-band selection on empty page; Ctrl/Cmd/Shift adds to the current selection. */
  const beginMarquee = (e: RPointerEvent) => {
    if (e.button !== 0) return
    takeFocus()
    if (tool !== 'select') return drawLine(e, tool)
    const rect = e.currentTarget.getBoundingClientRect()
    const add = e.ctrlKey || e.metaKey || e.shiftKey
    const base = add ? selection : []
    if (!add) setSelection([])
    const z = viewRef.current.zoom
    const x0 = (e.clientX - rect.left) / z
    const y0 = (e.clientY - rect.top) / z
    let moved = false
    const move = (ev: PointerEvent) => {
      const x1 = (ev.clientX - rect.left) / z
      const y1 = (ev.clientY - rect.top) / z
      if (!moved && Math.hypot(x1 - x0, y1 - y0) * z < 4) return
      moved = true
      const box: Box = {
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        w: Math.abs(x1 - x0),
        h: Math.abs(y1 - y0),
      }
      setMarquee(box)
      const hit = layoutRef.current.items
        .filter(
          (it) =>
            it.x < box.x + box.w &&
            it.x + it.w > box.x &&
            it.y < box.y + box.h &&
            it.y + it.h > box.y,
        )
        .map((it) => it.id)
      setSelection([...new Set([...base, ...hit])])
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      setMarquee(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const onDrop = (e: DragEvent) => {
    const raw = e.dataTransfer.getData(POP_DRAG_MIME)
    if (!raw || !engine || !sample) return
    e.preventDefault()
    const rect = surface.current?.getBoundingClientRect()
    if (!rect) return
    const x = Math.max(0, (e.clientX - rect.left) / zoom - 40)
    const y = Math.max(0, (e.clientY - rect.top) / zoom - 20)
    const { pop } = JSON.parse(raw) as { pop: string | null }
    const doc = useWorkspace.getState().doc
    // samples ticked in the sidebar for this layout: one plot of the population per ticked sample,
    // the same ones (and order) the sidebar shows ticked
    const ticked = tickedInScope(
      getDefaultStore().get(acrossSamplesAtom),
      layout.id,
      scopeSamples(doc, layout.groupId, layout.scope),
    )
    if (ticked.length > 0) {
      setSelection(addPlotsAcrossSamples(layout, doc, ticked, pop))
      return
    }
    const item = {
      ...plotItemFor(doc, sample, pop, { x, y }),
      ...plotTileSize(pageDims(layout.page), layout.items),
    }
    // dropped on free space it stays where it fell; onto other items it goes to the first free slot
    const hits = layout.items.some(
      (i) =>
        item.x < i.x + i.w && item.x + item.w > i.x && item.y < i.y + i.h && item.y + item.h > i.y,
    )
    if (hits) addItemAuto(layout, item)
    else setItems(layout, [...layout.items, item])
    setSelection([item.id])
  }

  useEffect(() => {
    if (tool === 'select') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTool('select')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tool, setTool])

  const selItems = layout.items.filter((i) => selection.includes(i.id))
  const single = selItems.length === 1 ? selItems[0] : undefined
  const group = selItems.length > 1 ? bounds(selItems) : null

  /** Page position (points) of a pointer event. */
  const pagePos = (e: { clientX: number; clientY: number }) => {
    const rect = surface.current?.getBoundingClientRect()
    return rect
      ? {
          x: Math.max(0, (e.clientX - rect.left) / zoom),
          y: Math.max(0, (e.clientY - rect.top) / zoom),
        }
      : null
  }

  const menuItems = (at: { x: number; y: number } | null): MenuEntry[] => {
    const sel = selection
    const paste: MenuEntry = {
      label: 'Paste',
      hint: `Paste copied items${at ? ' here' : ''} (${formatShortcut('mod+v')})`,
      onSelect: () => setSelection(pasteItems(layout, at ?? undefined)),
    }
    if (at || sel.length === 0)
      return [
        ...(hasCopiedItems() ? [paste] : []),
        {
          label: 'Select all',
          hint: `Select every item on the page (${formatShortcut('mod+a')})`,
          onSelect: () => setSelection(layout.items.map((i) => i.id)),
        },
      ]
    const asItems = selItems.map((i) => ({ id: i.id, box: { x: i.x, y: i.y, w: i.w, h: i.h } }))
    return [
      {
        label: 'Cut',
        hint: formatShortcut('mod+x'),
        onSelect: () => {
          if (copyItemsWithImage(layout, sel, env, iter) > 0) removeItems(layout, sel)
        },
      },
      {
        label: 'Copy',
        hint: formatShortcut('mod+c'),
        onSelect: () => copyItemsWithImage(layout, sel, env, iter),
      },
      ...(hasCopiedItems() ? [paste] : []),
      {
        label: 'Duplicate',
        hint: formatShortcut('mod+d'),
        onSelect: () => setSelection(duplicateItems(layout, sel)),
      },
      { label: 'Delete', hint: 'Delete', danger: true, onSelect: () => removeItems(layout, sel) },
      null,
      { label: 'Bring to front', onSelect: () => zOrder(layout, sel, 'front') },
      { label: 'Send to back', onSelect: () => zOrder(layout, sel, 'back') },
      ...(sel.length >= 2
        ? [
            null,
            ...ALIGN_MENU.map(({ mode, label }) => ({
              label,
              onSelect: () => moveItemsTo(layout, align(asItems, mode)),
            })),
          ]
        : []),
      ...(sel.length >= 3
        ? [
            {
              label: 'Distribute horizontally',
              onSelect: () => moveItemsTo(layout, distribute(asItems, 'h')),
            },
            {
              label: 'Distribute vertically',
              onSelect: () => moveItemsTo(layout, distribute(asItems, 'v')),
            },
          ]
        : []),
    ]
  }

  /** Where a point of a (maybe turned) item's box lies on the page: `(fx, fy)` are box fractions. */
  const turned = (b: Box, rot: number, fx: number, fy: number, extra = 0) => {
    const r = (rot * Math.PI) / 180
    const lx = (fx - 0.5) * b.w
    const ly = (fy - 0.5) * b.h + extra
    return {
      x: b.x + b.w / 2 + lx * Math.cos(r) - ly * Math.sin(r),
      y: b.y + b.h / 2 + lx * Math.sin(r) + ly * Math.cos(r),
    }
  }

  const handlesFor = (b: Box, item: LayoutItem | null, testId: string) =>
    HANDLES.filter((h) => item?.kind !== 'line' || h.h === 'e' || h.h === 'w').map((h) => {
      const p = turned(b, item?.rotation ?? 0, h.cx, h.cy)
      return (
        <div
          key={h.h}
          className="fs-lay-handle"
          data-testid={`${testId}-${h.h}`}
          title={HANDLE_TIP}
          style={{ left: p.x * zoom, top: p.y * zoom, cursor: h.cursor }}
          onPointerDown={(e) => begin(e, item, 'resize', h.h)}
          aria-hidden="true"
        />
      )
    })

  /** The round handle above a selected item: drag it around the item to turn it. */
  const rotateHandle = (item: LayoutItem) => {
    const p = turned(item, item.rotation ?? 0, 0.5, 0, -26 / zoom)
    return (
      <div
        className="fs-lay-handle fs-lay-rotate"
        data-testid="layout-rotate-handle"
        title="Drag to rotate (Shift: 15° steps, Alt: no snapping)"
        style={{ left: p.x * zoom, top: p.y * zoom }}
        onPointerDown={(e) => beginRotate(e, item)}
        aria-hidden="true"
      />
    )
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the page only forwards pointer/drop events; every item on it is a keyboard-operable button
    <div
      className={`fs-lay-page${tool !== 'select' ? ' is-drawing' : ''}`}
      ref={surface}
      style={{ width: page.width * zoom, height: page.height * zoom }}
      data-testid="layout-page"
      onPointerDown={beginMarquee}
      onContextMenu={(e) => {
        e.preventDefault()
        setSelection([])
        setMenu({ x: e.clientX, y: e.clientY, at: pagePos(e) })
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(POP_DRAG_MIME)) e.preventDefault()
      }}
      onDrop={onDrop}
      role="presentation"
    >
      <svg
        width={page.width * zoom}
        height={page.height * zoom}
        viewBox={`0 0 ${page.width} ${page.height}`}
        xmlns="http://www.w3.org/2000/svg"
        fontFamily={layout.style.fontFamily}
        style={{ position: 'absolute', inset: 0 }}
        aria-hidden="true"
      >
        <rect width={page.width} height={page.height} fill="#ffffff" />
        {layout.items.map((it) => (
          <ItemSvg key={it.id} env={env} layout={layout} item={it} iter={iter} />
        ))}
      </svg>
      <div className="fs-lay-overlay">
        {layout.items.map((it) => {
          const selected = selection.includes(it.id)
          return (
            <button
              type="button"
              key={it.id}
              className={`fs-lay-item${selected ? ' is-selected' : ''}`}
              data-testid={`layout-item-${it.kind}`}
              title={ITEM_TIP}
              style={{
                left: it.x * zoom,
                top: it.y * zoom,
                width: it.w * zoom,
                height: it.h * zoom,
                ...(it.rotation ? { transform: `rotate(${it.rotation}deg)` } : {}),
              }}
              onPointerDown={(e) => begin(e, it, 'move', null)}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (!selection.includes(it.id)) setSelection([it.id])
                setMenu({ x: e.clientX, y: e.clientY, at: null })
              }}
              aria-label={`${it.kind} item`}
              aria-pressed={selected}
              data-item={it.id}
              // Reaching an item with the keyboard selects it, as a click does, so Delete,
              // Ctrl+D and the arrows act on it. Pointer focus is left to the drag code.
              onFocus={(e) => {
                if (!selected && e.currentTarget.matches(':focus-visible')) setSelection([it.id])
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setSelection([it.id])
                }
              }}
            />
          )
        })}
        {single && handlesFor(single, single, 'layout-handle')}
        {single && rotateHandle(single)}
        {ghost && (
          <svg
            className="fs-lay-ghost"
            width={page.width * zoom}
            height={page.height * zoom}
            aria-hidden="true"
          >
            <line
              x1={ghost.x1 * zoom}
              y1={ghost.y1 * zoom}
              x2={ghost.x2 * zoom}
              y2={ghost.y2 * zoom}
              stroke="var(--fs-accent)"
              strokeWidth={2}
              strokeDasharray="5 3"
            />
          </svg>
        )}
        {group && (
          <>
            <div
              className="fs-lay-groupbox"
              data-testid="layout-groupbox"
              style={{
                left: group.x * zoom,
                top: group.y * zoom,
                width: group.w * zoom,
                height: group.h * zoom,
              }}
            />
            {handlesFor(group, null, 'layout-group-handle')}
          </>
        )}
        {marquee && (
          <div
            className="fs-lay-marquee"
            data-testid="layout-marquee"
            style={{
              left: marquee.x * zoom,
              top: marquee.y * zoom,
              width: marquee.w * zoom,
              height: marquee.h * zoom,
            }}
          />
        )}
        {guides.lines.map((g) => (
          <div
            key={`${g.axis}${g.pos}`}
            className={`fs-lay-guide fs-lay-guide-${g.axis}`}
            data-testid="layout-guide"
            style={g.axis === 'x' ? { left: g.pos * zoom } : { top: g.pos * zoom }}
          />
        ))}
        {guides.gaps.flatMap((g) =>
          g.gaps.map(([a, b]) => (
            <div
              key={`${g.axis}${a}-${b}`}
              className={`fs-lay-gap fs-lay-gap-${g.axis}`}
              data-testid="layout-gap"
              style={
                g.axis === 'x'
                  ? { left: a * zoom, width: (b - a) * zoom, top: g.at * zoom }
                  : { top: a * zoom, height: (b - a) * zoom, left: g.at * zoom }
              }
            />
          )),
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.at)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
