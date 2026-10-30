import { type PointerEvent as RPointerEvent, useRef, useState } from 'react'

/** Drag handle under a plot: changes its height (arrow keys too, Shift for big steps, double-click resets). */
export function HeightGrip({
  height,
  onChange,
  min = 240,
  max = 1400,
  reset = 480,
  label,
}: {
  height: number
  onChange: (h: number) => void
  min?: number
  max?: number
  reset?: number
  label: string
}) {
  const start = useRef({ y: 0, h: 0 })
  const [drag, setDrag] = useState(false)
  const clamp = (h: number) => Math.min(max, Math.max(min, Math.round(h)))
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    start.current = { y: e.clientY, h: height }
    setDrag(true)
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter has no native element
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuenow={height}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-tip="Drag to resize · double-click to reset"
      className={`fs-an-heightgrip${drag ? ' is-dragging' : ''}`}
      onPointerDown={down}
      onPointerMove={(e) => drag && onChange(clamp(start.current.h + e.clientY - start.current.y))}
      onPointerUp={() => setDrag(false)}
      onPointerCancel={() => setDrag(false)}
      onDoubleClick={() => onChange(clamp(reset))}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 80 : 20
        if (e.key === 'ArrowUp') onChange(clamp(height - step))
        if (e.key === 'ArrowDown') onChange(clamp(height + step))
      }}
    />
  )
}
