import { gateColor } from '@flowstate/plot-engine'
import type { GateDoc } from '@flowstate/state'
import { ChevronRight, Trash2 } from 'lucide-react'
import {
  type KeyboardEvent,
  type MouseEvent as RMouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { childrenOf, fmtCount, fmtPct, treeRows } from './lib'

interface Props {
  gates: GateDoc[]
  counts: Record<string, number> | undefined
  total: number | undefined
  tailored: ReadonlySet<string>
  /** Gate highlighted in the tree / on the plot. */
  selectedGate: string | null
  /** Population whose events the plot shows (null = all events). */
  viewing: string | null
  /** Populations picked together; ids, with `__root__` for All events. */
  multi: readonly string[]
  onMulti: (ids: string[], clicked?: string) => void
  onSelectRoot: () => void
  onSelectGate: (id: string) => void
  onDrill: (id: string) => void
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
  onContextMenu: (id: string, x: number, y: number) => void
  pending: boolean
}

const ROOT = '__root__'

export function PopulationTree(p: Props) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string>(ROOT)
  const rows = useMemo(() => treeRows(p.gates, collapsed), [p.gates, collapsed])
  const order = useMemo(() => [ROOT, ...rows.map((r) => r.gate.id)], [rows])
  const refs = useRef(new Map<string, HTMLDivElement>())
  const byId = useMemo(() => new Map(p.gates.map((g) => [g.id, g])), [p.gates])

  useEffect(() => {
    if (p.selectedGate) setFocusId(p.selectedGate)
  }, [p.selectedGate])

  const anchor = useRef<string>(ROOT)
  const viewingId = p.viewing ?? ROOT
  /** Ctrl/Cmd toggles one population in the set, Shift picks the range from the last click. Returns true when handled. */
  const multiClick = (e: RMouseEvent, id: string): boolean => {
    const ctrl = e.ctrlKey || e.metaKey
    if (!ctrl && !e.shiftKey) {
      anchor.current = id
      if (p.multi.length) p.onMulti([])
      return false
    }
    const base = p.multi.length > 0 ? [...p.multi] : [viewingId]
    let next: string[]
    if (e.shiftKey) {
      const a = order.indexOf(anchor.current)
      const b = order.indexOf(id)
      const [lo, hi] = a <= b ? [a, b] : [b, a]
      next = order.slice(Math.max(0, lo), hi + 1)
    } else {
      next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id]
      anchor.current = id
    }
    p.onMulti(next.length > 1 ? next : [], id)
    setFocusId(id)
    return true
  }

  const toggle = (id: string) =>
    setCollapsed((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  const focus = (id: string) => {
    setFocusId(id)
    refs.current.get(id)?.focus()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (editing) return
    const i = order.indexOf(focusId)
    const g = byId.get(focusId)
    const hasKids = g ? childrenOf(p.gates, g.id).length > 0 : false
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        focus(order[Math.min(order.length - 1, i + 1)] ?? ROOT)
        break
      case 'ArrowUp':
        e.preventDefault()
        focus(order[Math.max(0, i - 1)] ?? ROOT)
        break
      case 'ArrowRight':
        if (g && hasKids && collapsed.has(g.id)) toggle(g.id)
        else if (g && hasKids) focus(order[i + 1] ?? focusId)
        break
      case 'ArrowLeft':
        if (g && hasKids && !collapsed.has(g.id)) toggle(g.id)
        else if (g?.parent) focus(g.parent)
        break
      case 'Enter':
        e.preventDefault()
        if (focusId === ROOT) p.onSelectRoot()
        else p.onDrill(focusId)
        break
      case ' ':
        e.preventDefault()
        if (focusId === ROOT) p.onSelectRoot()
        else p.onSelectGate(focusId)
        break
      case 'F2':
        if (g) {
          e.preventDefault()
          setEditing(g.id)
        }
        break
      case 'Delete':
      case 'Backspace':
        if (g) {
          e.preventDefault()
          p.onDelete(g.id)
        }
        break
    }
  }

  const parentCount = (g: GateDoc) => (g.parent ? p.counts?.[g.parent] : p.total)

  return (
    <div
      className="fs-g-tree"
      role="tree"
      aria-multiselectable="true"
      aria-label="Populations"
      aria-busy={p.pending}
      onKeyDown={onKeyDown}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard handling lives on the tree container (roving focus) */}
      <div
        role="treeitem"
        aria-level={1}
        aria-selected={
          p.multi.length > 0
            ? p.multi.includes(ROOT)
            : p.selectedGate === null && p.viewing === null
        }
        aria-current={p.viewing === null ? 'true' : undefined}
        tabIndex={focusId === ROOT ? 0 : -1}
        ref={(el) => {
          if (el) refs.current.set(ROOT, el)
        }}
        className="fs-g-row fs-g-row-root"
        data-selected={
          p.multi.length > 0
            ? p.multi.includes(ROOT)
              ? ''
              : undefined
            : p.selectedGate === null && p.viewing === null
              ? ''
              : undefined
        }
        onClick={(e) => {
          if (multiClick(e, ROOT)) return
          setFocusId(ROOT)
          p.onSelectRoot()
        }}
      >
        <span className="fs-g-caret" />
        <span className="fs-g-dot" style={{ background: 'var(--fs-fg-faint)' }} />
        <span className="fs-g-rowname">All events</span>
        <span className="fs-g-rowcount fs-num">{fmtCount(p.total)}</span>
        <span className="fs-g-rowpct fs-num" />
      </div>
      {rows.map(({ gate: g, depth }, k) => {
        const kids = childrenOf(p.gates, g.id).length > 0
        const isSel = p.multi.length > 0 ? p.multi.includes(g.id) : p.selectedGate === g.id
        const color = g.color ?? gateColor(k)
        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard handling lives on the tree container (roving focus)
          <div
            key={g.id}
            role="treeitem"
            aria-level={depth + 2}
            aria-selected={isSel}
            aria-expanded={kids ? !collapsed.has(g.id) : undefined}
            aria-current={p.viewing === g.id ? 'true' : undefined}
            tabIndex={focusId === g.id ? 0 : -1}
            ref={(el) => {
              if (el) refs.current.set(g.id, el)
              else refs.current.delete(g.id)
            }}
            className="fs-g-row"
            data-selected={isSel ? '' : undefined}
            data-viewing={p.viewing === g.id ? '' : undefined}
            data-testid={`tree-${g.name}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={(e) => {
              if (multiClick(e, g.id)) return
              setFocusId(g.id)
              p.onSelectGate(g.id)
            }}
            onDoubleClick={() => p.onDrill(g.id)}
            onContextMenu={(e) => {
              e.preventDefault()
              setFocusId(g.id)
              p.onSelectGate(g.id)
              p.onContextMenu(g.id, e.clientX, e.clientY)
            }}
          >
            <button
              type="button"
              className="fs-g-caret"
              tabIndex={-1}
              aria-label={collapsed.has(g.id) ? 'Expand' : 'Collapse'}
              style={{ visibility: kids ? 'visible' : 'hidden' }}
              onClick={(e) => {
                e.stopPropagation()
                toggle(g.id)
              }}
            >
              <ChevronRight size={12} className={collapsed.has(g.id) ? '' : 'fs-g-open'} />
            </button>
            <span className="fs-g-dot" style={{ background: color }} />
            {editing === g.id ? (
              <input
                // biome-ignore lint/a11y/noAutofocus: rename starts focused by design
                autoFocus
                className="fs-g-rename-inline"
                aria-label="Population name"
                defaultValue={g.name}
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') {
                    p.onRename(g.id, e.currentTarget.value)
                    setEditing(null)
                    refs.current.get(g.id)?.focus()
                  }
                  if (e.key === 'Escape') {
                    setEditing(null)
                    refs.current.get(g.id)?.focus()
                  }
                }}
                onBlur={(e) => {
                  if (editing === g.id) p.onRename(g.id, e.currentTarget.value)
                  setEditing(null)
                }}
              />
            ) : (
              <span className="fs-g-rowname" title={g.name}>
                {g.name}
                {p.tailored.has(g.id) && (
                  <span
                    className="fs-g-tailored"
                    role="img"
                    title="Edited for this sample only"
                    aria-label="tailored"
                  />
                )}
              </span>
            )}
            <span className="fs-g-rowcount fs-num">{fmtCount(p.counts?.[g.id])}</span>
            <span className="fs-g-rowpct fs-num">{fmtPct(p.counts?.[g.id], parentCount(g))}</span>
            <button
              type="button"
              className="fs-g-rowdel"
              tabIndex={-1}
              aria-label={`Delete ${g.name}`}
              onClick={(e) => {
                e.stopPropagation()
                p.onDelete(g.id)
              }}
            >
              <Trash2 size={12} />
            </button>
          </div>
        )
      })}
      {rows.length === 0 && (
        <p className="fs-hint fs-g-treehint">
          Pick a gate tool (R, P, E, Q, G) and draw on the plot to create populations.
        </p>
      )}
    </div>
  )
}
