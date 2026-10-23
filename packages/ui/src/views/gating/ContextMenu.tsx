import { type ReactNode, useEffect, useRef } from 'react'

export interface MenuItem {
  label: string
  hint?: string
  icon?: ReactNode
  danger?: boolean
  onSelect: () => void
}

/** `null` entries are separators. */
export type MenuEntry = MenuItem | null

interface Props {
  x: number
  y: number
  items: MenuEntry[]
  onClose: () => void
}

/** Small right-click menu: closes on outside click, Escape or selection; arrow keys move focus. */
export function ContextMenu({ x, y, items: raw, onClose }: Props) {
  // No leading, trailing or doubled separators (an item left out by its condition would strand one).
  const items = raw.filter((it, i, a) => it || (i > 0 && a[i - 1] && a.slice(i + 1).some(Boolean)))
  const anyIcon = items.some((it) => it?.icon)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const btns = [...(ref.current?.querySelectorAll('button') ?? [])]
      const i = btns.indexOf(document.activeElement as HTMLButtonElement)
      const next = e.key === 'ArrowDown' ? i + 1 : i - 1
      btns[(next + btns.length) % btns.length]?.focus()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    ref.current?.querySelector('button')?.focus()
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [onClose])
  const left = Math.min(x, window.innerWidth - 210)
  const top = Math.min(y, window.innerHeight - (items.length * 28 + 16))
  return (
    <div className="fs-g-ctx" ref={ref} role="menu" style={{ left, top }}>
      {items.map((it, i) =>
        it ? (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: static menu
            key={i}
            type="button"
            role="menuitem"
            data-danger={it.danger || undefined}
            title={it.hint}
            onClick={() => {
              onClose()
              it.onSelect()
            }}
          >
            {it.icon ?? (anyIcon && <span className="fs-g-ctx-noicon" aria-hidden="true" />)}
            {it.label}
          </button>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: static menu
          <hr key={i} />
        ),
      )}
    </div>
  )
}
