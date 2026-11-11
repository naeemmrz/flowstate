import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react'

const MIN = 56
const MAX = 900
const KEY = 'fs.layout.listHeight.'

function stored(key: string): number | null {
  try {
    const v = Number(localStorage.getItem(KEY + key))
    return v >= MIN && v <= MAX ? v : null
  } catch {
    return null
  }
}

/**
 * A list in the Layout sidebar whose height the user sets: drag the bar under it (or focus it and
 * use the arrow keys; double-click resets). Until then it is as tall as its content, up to
 * `fallback` points, and scrolls. The height is kept for next time.
 */
export function ResizableList({
  storageKey,
  label,
  fallback,
  children,
}: {
  storageKey: string
  label: string
  fallback: number
  children: ReactNode
}) {
  const [height, setHeight] = useState<number | null>(() => stored(storageKey))
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; h: number } | null>(null)
  const save = (h: number | null) => {
    setHeight(h)
    try {
      if (h === null) localStorage.removeItem(KEY + storageKey)
      else localStorage.setItem(KEY + storageKey, String(Math.round(h)))
    } catch {
      // storage unavailable: the size lasts for this session only
    }
  }
  const clamp = (h: number) => Math.max(MIN, Math.min(MAX, h))
  const current = () => box.current?.getBoundingClientRect().height ?? fallback
  const down = (e: PointerEvent) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { y: e.clientY, h: current() }
  }
  const move = (e: PointerEvent) => {
    if (drag.current) setHeight(clamp(drag.current.h + e.clientY - drag.current.y))
  }
  const up = (e: PointerEvent) => {
    if (!drag.current) return
    drag.current = null
    e.currentTarget.releasePointerCapture(e.pointerId)
    save(clamp(current()))
  }
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 80 : 24
    if (e.key === 'ArrowDown') save(clamp(current() + step))
    else if (e.key === 'ArrowUp') save(clamp(current() - step))
    else if (e.key === 'Home') save(MIN)
    else if (e.key === 'Escape') save(null)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div className="fs-lay-resizable">
      <div
        ref={box}
        className="fs-lay-resizable-body"
        style={height === null ? { maxHeight: fallback } : { height }}
      >
        {children}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable window splitter, which <hr> cannot be */}
      <div
        className="fs-lay-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label={`Resize the ${label} list`}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={Math.round(height ?? fallback)}
        tabIndex={0}
        title="Drag to resize this list (double-click: back to automatic)"
        data-testid={`layout-resize-${storageKey}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={() => save(null)}
        onKeyDown={key}
      />
    </div>
  )
}
