import {
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type FocusEvent as RFocusEvent,
  type PointerEvent as RPointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import '../project/dialogs.css'
import './middle.css'

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>

/** Boxed icon button used in panel headers. */
/**
 * A name that, when its cell is too narrow, loses the middle rather than the end: sample names of
 * one experiment share a long start, and the end ("PBMC12_WT") is what tells them apart.
 */
export function MiddleName({ text }: { text: string }) {
  const n = Math.min(16, Math.floor(text.length / 2))
  return (
    <span className="fs-midname">
      <span className="fs-midname-head">{text.slice(0, text.length - n)}</span>
      <span className="fs-midname-tail">{text.slice(text.length - n)}</span>
    </span>
  )
}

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

/** Focus `el` once the current update settles, unless something else took focus meanwhile. */
export function refocus(el: Element | null | undefined): void {
  setTimeout(() => {
    const a = document.activeElement
    if (el instanceof HTMLElement && el.isConnected && (!a || a === document.body)) el.focus()
  }, 0)
}

/** Middle ellipsis so names that differ at the end (donor1.fcs / donor2.fcs) stay distinguishable. */
export function middleEllipsis(text: string, max: number): string {
  if (text.length <= max || max < 5) return text
  const keep = max - 1
  const tail = Math.ceil(keep / 2)
  return `${text.slice(0, keep - tail)}…${text.slice(text.length - tail)}`
}

type DialogSize = { w: number; h: number }
const DIALOG_MIN: DialogSize = { w: 320, h: 180 }
const DIALOG_STEP = 16
const dialogKey = (name: string) => `flowstate.dialog.${name}`

function loadDialogSize(name: string): DialogSize | null {
  try {
    const v = JSON.parse(localStorage.getItem(dialogKey(name)) ?? 'null') as Partial<DialogSize>
    if (v && Number.isFinite(v.w) && Number.isFinite(v.h))
      return { w: v.w as number, h: v.h as number }
  } catch {
    /* unavailable or corrupt: default size */
  }
  return null
}

function saveDialogSize(name: string, size: DialogSize | null): void {
  try {
    if (size) localStorage.setItem(dialogKey(name), JSON.stringify(size))
    else localStorage.removeItem(dialogKey(name))
  } catch {
    /* private mode: size is not remembered */
  }
}

const clampSize = (s: DialogSize): DialogSize => ({
  w: Math.round(
    Math.max(Math.min(DIALOG_MIN.w, window.innerWidth - 32), Math.min(s.w, window.innerWidth - 32)),
  ),
  h: Math.round(
    Math.max(
      Math.min(DIALOG_MIN.h, window.innerHeight - 32),
      Math.min(s.h, window.innerHeight - 32),
    ),
  ),
})

/** Fixed-position strip along the right or bottom edge of the dialog (clear of the corner grip). */
function edgeStyle(side: 'e' | 's', r: DOMRect): CSSProperties {
  const base: CSSProperties = {
    position: 'fixed',
    zIndex: 2,
    touchAction: 'none',
    background: 'transparent',
  }
  return side === 'e'
    ? {
        ...base,
        left: r.right - 5,
        top: r.top + 12,
        width: 10,
        height: Math.max(0, r.height - 36),
        cursor: 'ew-resize',
      }
    : {
        ...base,
        left: r.left + 12,
        top: r.bottom - 5,
        width: Math.max(0, r.width - 36),
        height: 10,
        cursor: 'ns-resize',
      }
}

/**
 * Modal on top of the app (native <dialog>: centred, focus trapped, Esc closes). Focus goes back
 * to the element that had it when the modal opened. Styles in project/dialogs.css.
 */
/**
 * Tab and Shift+Tab cycle inside a modal dialog instead of leaving it (for the browser's own UI,
 * or, in one of FlowState's tabs, for the tab bar around it).
 */
export function trapTab(e: KeyboardEvent<HTMLDialogElement>): void {
  if (e.key !== 'Tab') return
  const items = [
    ...e.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => el.getClientRects().length > 0)
  const first = items[0]
  const last = items.at(-1)
  if (!first || !last) return
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

export function Modal({
  title,
  onClose,
  children,
  wide,
  role,
  testId,
  className,
  name,
  resizable,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  role?: 'dialog' | 'alertdialog'
  testId?: string
  className?: string
  /** Key of the remembered size (default: the test id, else the title). */
  name?: string
  /** A handle at the bottom-right corner resizes the dialog (default on; off for alert dialogs). */
  resizable?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const canResize = resizable ?? role !== 'alertdialog'
  const key = name ?? testId ?? title.replace(/[^\w]+/g, '-').slice(0, 32)
  const [size, setSize] = useState<DialogSize | null>(() =>
    canResize ? loadDialogSize(key) : null,
  )
  const drag = useRef<{
    x: number
    y: number
    w: number
    h: number
    axis: 'x' | 'y' | 'xy'
  } | null>(null)
  /** The dialog's box on screen: where the edge handles sit (they stay put while the content scrolls). */
  const [edge, setEdge] = useState<DOMRect | null>(null)
  const apply = (s: DialogSize | null, save: boolean) => {
    const c = s && clampSize(s)
    setSize(c)
    if (save) saveDialogSize(key, c)
  }
  const current = (): DialogSize => {
    const r = ref.current?.getBoundingClientRect()
    return size ?? { w: r?.width ?? DIALOG_MIN.w, h: r?.height ?? DIALOG_MIN.h }
  }
  const onHandleDown = (e: RPointerEvent<HTMLElement>, axis: 'x' | 'y' | 'xy' = 'xy') => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const c = current()
    drag.current = { x: e.clientX, y: e.clientY, axis, ...c }
  }
  const onHandleMove = (e: RPointerEvent<HTMLElement>) => {
    const d = drag.current
    // The dialog stays centred, so each edge moves half the size change: double it to follow the pointer.
    if (d)
      apply(
        {
          w: d.axis === 'y' ? d.w : d.w + 2 * (e.clientX - d.x),
          h: d.axis === 'x' ? d.h : d.h + 2 * (e.clientY - d.y),
        },
        false,
      )
  }
  const onHandleUp = () => {
    if (!drag.current) return
    drag.current = null
    if (size) saveDialogSize(key, size)
  }
  const onHandleKey = (e: KeyboardEvent<HTMLElement>) => {
    const dx = e.key === 'ArrowRight' ? DIALOG_STEP : e.key === 'ArrowLeft' ? -DIALOG_STEP : 0
    const dy = e.key === 'ArrowDown' ? DIALOG_STEP : e.key === 'ArrowUp' ? -DIALOG_STEP : 0
    if (!dx && !dy) return
    e.preventDefault()
    e.stopPropagation()
    const c = current()
    apply({ w: c.w + dx, h: c.h + dy }, true)
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the size changes
  useLayoutEffect(() => {
    const d = ref.current
    if (!canResize || !d) return
    const measure = () => setEdge(d.getBoundingClientRect())
    measure()
    window.addEventListener('resize', measure)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    ro?.observe(d)
    return () => {
      window.removeEventListener('resize', measure)
      ro?.disconnect()
    }
  }, [canResize, size])
  useEffect(() => {
    const opener = document.activeElement
    const d = ref.current
    if (d && !d.open) {
      d.showModal()
      // React's autoFocus runs before the dialog is open; mark the default control instead.
      d.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    }
    return () => refocus(opener)
  }, [])
  return (
    <dialog
      ref={ref}
      className={`${className ? `fs-modal ${className}` : 'fs-modal'}${size ? ' fs-modal-sized' : ''}`}
      style={
        size
          ? { width: size.w, height: size.h }
          : wide
            ? { width: 'min(720px, calc(100vw - 32px))' }
            : undefined
      }
      aria-labelledby={id}
      role={role === 'alertdialog' ? 'alertdialog' : undefined}
      data-testid={testId}
      onKeyDown={trapTab}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <h2 id={id} className="fs-modal-title">
        {title}
      </h2>
      {children}
      {canResize && edge && (
        <>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-only edge handle; the corner grip is the keyboard control */}
          <div
            aria-hidden="true"
            data-testid="modal-edge-e"
            data-no-tip
            style={edgeStyle('e', edge)}
            onPointerDown={(e) => onHandleDown(e, 'x')}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onPointerCancel={onHandleUp}
            onDoubleClick={() => apply(null, true)}
          />
          {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-only edge handle; the corner grip is the keyboard control */}
          <div
            aria-hidden="true"
            data-testid="modal-edge-s"
            data-no-tip
            style={edgeStyle('s', edge)}
            onPointerDown={(e) => onHandleDown(e, 'y')}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onPointerCancel={onHandleUp}
            onDoubleClick={() => apply(null, true)}
          />
        </>
      )}
      {canResize && (
        <button
          type="button"
          className="fs-modal-grip"
          aria-label="Resize dialog (arrow keys)"
          data-testid="modal-grip"
          data-no-tip
          title="Drag to resize; double-click to reset"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={onHandleUp}
          onKeyDown={onHandleKey}
          onDoubleClick={() => apply(null, true)}
        />
      )}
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
