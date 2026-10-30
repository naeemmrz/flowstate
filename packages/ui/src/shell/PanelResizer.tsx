import { type CSSProperties, type PointerEvent as RPointerEvent, useRef, useState } from 'react'

/**
 * Draggable divider. `side` is the side of the layout the panel sits on: dragging towards the
 * centre widens it. Absolutely positioned by default (pass `style`); use `inline` inside a flex row.
 */
export function PanelResizer({
  side,
  width,
  onChange,
  min = 200,
  max = 640,
  label,
  style,
  inline,
  reset = 280,
  collapseBelow,
}: {
  side: 'left' | 'right'
  width: number
  onChange: (w: number) => void
  min?: number
  max?: number
  label: string
  style?: CSSProperties
  inline?: boolean
  /** Width restored on double-click. */
  reset?: number
  /** Dragging narrower than this collapses the panel to 0. */
  collapseBelow?: number
}) {
  const start = useRef({ x: 0, w: 0 })
  const [drag, setDrag] = useState(false)
  const clamp = (w: number) => {
    if (collapseBelow !== undefined && w < collapseBelow) return 0
    return Math.min(max, Math.max(min, Math.round(w)))
  }
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    start.current = { x: e.clientX, w: width }
    setDrag(true)
  }
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag) return
    const dx = e.clientX - start.current.x
    onChange(clamp(start.current.w + (side === 'right' ? -dx : dx)))
  }
  const up = () => setDrag(false)
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter has no native element
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={collapseBelow !== undefined ? 0 : min}
      aria-valuemax={max}
      tabIndex={0}
      data-tip="Drag to resize · double-click to reset"
      className={`fs-resizer${inline ? ' fs-resizer-inline' : ''}${drag ? ' is-dragging' : ''}`}
      style={style}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={() => onChange(clamp(reset))}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10
        const dir = side === 'right' ? 1 : -1
        if (e.key === 'ArrowLeft') onChange(clamp(width + dir * step))
        if (e.key === 'ArrowRight') onChange(clamp(width - dir * step))
      }}
    />
  )
}
