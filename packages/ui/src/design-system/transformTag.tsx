import type { TransformSpec } from '@flowstate/schemas'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

/** Short axis-label names of the transforms ("Lin", "Log", "Logicle", …). */
export const TRANSFORM_TAGS: Record<TransformSpec['type'], string> = {
  linear: 'Lin',
  log: 'Log',
  logicle: 'Logicle',
  biex: 'Biex',
  asinh: 'Asinh',
}

export const transformTag = (t: TransformSpec | { type: string }): string =>
  TRANSFORM_TAGS[t.type as TransformSpec['type']] ?? t.type

/**
 * Open/close state of the popover a transform tag opens: closes on Escape and on a press outside
 * `ref` (the element holding both the tag and its popover). Spread nothing; wire `toggle` to the
 * tag's `onClick` and render the popover while `open`.
 */
export function useTransformTag() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLElement | null>(null)
  const toggle = useCallback(() => setOpen((o) => !o), [])
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return { open, toggle, close, ref }
}

/**
 * A small tag on an axis label naming its transform; pressing it opens the transform popover.
 * Integration in the gating axis: render `<TransformTag axis="x" spec={dim.transform}
 * open={open === 'transform'} onClick={...} />` next to the axis name button.
 */
export function TransformTag({
  axis,
  spec,
  open,
  onClick,
  children,
}: {
  axis: 'x' | 'y'
  spec: TransformSpec | { type: string }
  open?: boolean
  onClick: () => void
  children?: ReactNode
}) {
  const name = transformTag(spec)
  return (
    <button
      type="button"
      className="fs-xtag"
      data-testid={`axis-${axis}-transform`}
      aria-label={`${axis.toUpperCase()} axis scale: ${name}`}
      aria-haspopup="dialog"
      aria-expanded={open ?? false}
      data-tip={`${axis.toUpperCase()} axis scale: ${name}. Press to change it.`}
      onClick={onClick}
    >
      {name}
      {children}
    </button>
  )
}
