import {
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type FocusEvent as RFocusEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import '../project/dialogs.css'

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>

/** Boxed icon button used in panel headers. */
export function IconButton({
  icon: I,
  label,
  onClick,
  testId,
  disabled,
}: {
  icon: Icon
  label: string
  onClick: () => void
  testId?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className="fs-iconbtn"
      aria-label={label}
      data-tip={label}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
    >
      <I size={14} aria-hidden />
    </button>
  )
}

/** Left-panel header: sentence-case bold title and optional actions (usually one IconButton). */
export function PanelHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="fs-phead">
      <h2 className="fs-phead-title">{title}</h2>
      {children && <div className="fs-phead-actions">{children}</div>}
    </div>
  )
}

/** Empty state: icon, sentence-case heading, one-line hint and a primary action. */
export function EmptyState({
  icon: I,
  title,
  hint,
  action,
  secondary,
  style,
}: {
  icon?: Icon
  title: string
  hint?: ReactNode
  action?: { label: string; onClick: () => void; icon?: Icon; testId?: string }
  secondary?: ReactNode
  style?: CSSProperties
}) {
  const A = action?.icon
  return (
    <div className="fs-empty" style={style}>
      {I && (
        <span className="fs-empty-icon" aria-hidden="true">
          <I size={22} />
        </span>
      )}
      <h2>{title}</h2>
      {hint && <p>{hint}</p>}
      {action && (
        <button
          type="button"
          className="fsx-btn fsx-btn-primary fs-empty-action"
          data-testid={action.testId}
          onClick={action.onClick}
        >
          {A && <A size={14} aria-hidden />}
          {action.label}
        </button>
      )}
      {secondary}
    </div>
  )
}

/** Segmented tab strip (role=tablist) with arrow-key navigation. */
export function TabStrip<T extends string>({
  tabs,
  value,
  onChange,
  label,
  idPrefix,
}: {
  tabs: readonly (readonly [T, string])[]
  value: T
  onChange: (v: T) => void
  label: string
  idPrefix?: string
}) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex(([v]) => v === value)
    let j = i
    if (e.key === 'ArrowRight') j = (i + 1) % tabs.length
    else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') j = 0
    else if (e.key === 'End') j = tabs.length - 1
    else return
    e.preventDefault()
    const next = tabs[j]
    if (!next) return
    onChange(next[0])
    const btn = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[j]
    btn?.focus()
  }
  return (
    <div className="fs-tabstrip" role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="tab"
          id={idPrefix ? `${idPrefix}-${v}` : undefined}
          aria-selected={value === v}
          tabIndex={value === v ? 0 : -1}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

/** Modal on top of the app (native <dialog>: focus trap, Esc closes). Styles in project/dialogs.css. */
export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="fs-modal"
      style={wide ? { width: 'min(720px, calc(100vw - 32px))' } : undefined}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <h2 id={id} className="fs-modal-title">
        {title}
      </h2>
      {children}
    </dialog>
  )
}

/**
 * Menu-button behaviour (role="menu"): opening focuses the first item; Arrow keys, Home and End
 * move between items; Escape closes and returns focus to the button; focus or a click outside
 * closes it. Spread `buttonProps` on the button and `menuProps` on the menu element.
 */
export function useMenu() {
  const [open, setOpen] = useState(false)
  const first = useRef<'first' | 'last'>('first')
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const items = () => [
    ...(menuRef.current?.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not(:disabled),[role="menuitemcheckbox"]:not(:disabled),[role="menuitemradio"]:not(:disabled)',
    ) ?? []),
  ]
  const close = useCallback((refocus = true) => {
    setOpen(false)
    if (refocus) buttonRef.current?.focus()
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: items() only reads refs
  useEffect(() => {
    if (!open) return
    const list = items()
    ;(first.current === 'last' ? list.at(-1) : list[0])?.focus()
    first.current = 'first'
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (!menuRef.current?.contains(t) && !buttonRef.current?.contains(t)) setOpen(false)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [open])
  const onMenuKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if ((e.target as HTMLElement).tagName === 'SELECT') return
    const list = items()
    if (!list.length) return
    const i = list.indexOf(document.activeElement as HTMLElement)
    let j: number
    if (e.key === 'ArrowDown') j = (i + 1) % list.length
    else if (e.key === 'ArrowUp') j = (i - 1 + list.length) % list.length
    else if (e.key === 'Home') j = 0
    else if (e.key === 'End') j = list.length - 1
    else return
    e.preventDefault()
    e.stopPropagation()
    list[j]?.focus()
  }
  const onBlur = (e: RFocusEvent<HTMLElement>) => {
    const next = e.relatedTarget as Node | null
    if (next && (menuRef.current?.contains(next) || buttonRef.current?.contains(next))) return
    if (next) setOpen(false)
  }
  return {
    open,
    setOpen,
    close,
    buttonProps: {
      ref: buttonRef,
      'aria-haspopup': 'menu' as const,
      'aria-expanded': open,
      onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          first.current = e.key === 'ArrowUp' ? 'last' : 'first'
          setOpen(true)
        }
      },
    },
    menuProps: { ref: menuRef, role: 'menu' as const, onKeyDown: onMenuKey, onBlur },
  }
}
