import { gateColor } from '@flowstate/plot-engine'
import { type GateDoc, useWorkspace } from '@flowstate/state'
import { ChevronRight, Trash2 } from 'lucide-react'
import type React from 'react'
import {
  type KeyboardEvent,
  type MouseEvent as RMouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useWaitingGates, waitingText } from '../../runtime'
import { childrenOf, fmtCount, fmtPct, lackText, NAME_MAX, treeRows } from './lib'
import { SignedName } from './SignedName'

interface Props {
  gates: GateDoc[]
  counts: Record<string, number> | undefined
  total: number | undefined
  tailored: ReadonlySet<string>
  /** Gates on a parameter this sample lacks, with the names (they count 0 events here). */
  missing?: ReadonlyMap<string, string[]>
  /** Gate highlighted in the tree / on the plot. */
  selectedGate: string | null
  /** Gates picked together with Ctrl+A on the plot (two or more); all rows show selected. */
  selectedGates?: readonly string[]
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
  /** Move a population under another (null = All events). Only offered when it would not make a cycle. */
  onReparent: (id: string, parent: string | null) => void
  pending: boolean
}

const ROOT = '__root__'

export function PopulationTree(p: Props) {
  const waiting = useWaitingGates()
  const steps = useWorkspace((s) => s.doc.steps)
  // cluster gates of several runs: say which run each belongs to
  const multiRun = useMemo(
    () =>
      new Set(p.gates.map((g) => g.stepId).filter((x): x is string => !!x && !!steps[x])).size > 1,
    [p.gates, steps],
  )
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string>(ROOT)
  const rows = useMemo(() => treeRows(p.gates, collapsed), [p.gates, collapsed])
  const [drag, setDrag] = useState<{ id: string; over: string | null; ok: boolean } | null>(null)
  /** Last row hovered that refused the dragged gate: a release there explains why. */
  const refused = useRef<{ target: string; at: number } | null>(null)
  /** A gate can move under `target` unless that is itself, one of its descendants or its parent already. */
  const canDrop = (id: string, target: string): boolean => {
    const t = target === ROOT ? null : target
    const g = p.gates.find((x) => x.id === id)
    if (!g || g.parent === t) return false
    if (t === null) return true
    const byParent = new Map<string, string | null>(p.gates.map((x) => [x.id, x.parent]))
    let cur: string | null | undefined = t
    const seen = new Set<string>()
    while (cur && !seen.has(cur)) {
      if (cur === id) return false
      seen.add(cur)
      cur = byParent.get(cur)
    }
    return true
  }
  const dropProps = (target: string) => ({
    'data-drop': drag && drag.over === target && drag.ok ? '' : undefined,
    'data-nodrop': drag && drag.over === target && !drag.ok && drag.id !== target ? '' : undefined,
    onDragOver: (e: React.DragEvent) => {
      if (!drag) return
      const ok = canDrop(drag.id, target)
      const own = target === ROOT ? null : target
      refused.current =
        !ok && target !== drag.id && p.gates.find((x) => x.id === drag.id)?.parent !== own
          ? { target, at: performance.now() }
          : null
      if (ok) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }
      if (drag.over !== target || drag.ok !== ok) setDrag({ ...drag, over: target, ok })
    },
    onDragLeave: () => {
      if (drag?.over === target) setDrag({ ...drag, over: null, ok: false })
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      const d = drag
      setDrag(null)
      if (d && canDrop(d.id, target)) p.onReparent(d.id, target === ROOT ? null : target)
    },
  })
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
      // Handled here, so the global shortcuts for the same keys must not run as well.
      case 'F2':
        if (g) {
          e.preventDefault()
          e.stopPropagation()
          setEditing(g.id)
        }
        break
      case 'Delete':
      case 'Backspace':
        if (g) {
          e.preventDefault()
          e.stopPropagation()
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
        {...dropProps(ROOT)}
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
        const isSel =
          p.multi.length > 0
            ? p.multi.includes(g.id)
            : p.selectedGate === g.id || !!p.selectedGates?.includes(g.id)
        const color = g.color ?? gateColor(k)
        const wait = waiting.get(g.id)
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
            draggable={editing !== g.id}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', g.name)
              setDrag({ id: g.id, over: null, ok: false })
            }}
            onDragEnd={(e) => {
              setDrag(null)
              const r = refused.current
              refused.current = null
              // Dropped on a row that refused it (its own subpopulation): say why.
              if (r && e.dataTransfer.dropEffect === 'none' && performance.now() - r.at < 300)
                p.onReparent(g.id, r.target)
            }}
            {...dropProps(g.id)}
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
                maxLength={NAME_MAX}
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
              <span className="fs-g-rowname" data-tip={g.name.length > 24 ? g.name : undefined}>
                <SignedName name={g.name} />
              </span>
            )}
            {multiRun && g.stepId && steps[g.stepId] && (
              <span
                className="fs-g-runbadge"
                data-testid="run-badge"
                data-tip={`Cluster gate of ${steps[g.stepId]?.name}`}
              >
                {steps[g.stepId]?.name}
              </span>
            )}
            {p.missing?.has(g.id) && (
              <span
                className="fs-g-warnbadge"
                role="img"
                data-testid="missing-badge"
                data-tip={`${lackText(p.missing.get(g.id) ?? [])}: 0 events in this gate`}
                aria-label={`needs ${p.missing.get(g.id)?.join(', ')}, which this sample lacks`}
              >
                ⚠
              </span>
            )}
            {p.tailored.has(g.id) && (
              <span
                className="fs-g-tailbadge"
                role="img"
                data-testid="tailored-badge"
                data-tip="Edited for this sample: its own version of the gate (the group's other samples use the group gate)"
                aria-label="edited for this sample"
              >
                †
              </span>
            )}
            {wait ? (
              <span
                className="fs-g-rowcount fs-num"
                data-testid="tree-waiting"
                data-tip={waitingText(wait)}
                style={{ fontStyle: 'italic' }}
              >
                {wait.failed ? '–' : 'computing…'}
              </span>
            ) : (
              <>
                <span className="fs-g-rowcount fs-num">{fmtCount(p.counts?.[g.id])}</span>
                <span className="fs-g-rowpct fs-num">
                  {fmtPct(p.counts?.[g.id], parentCount(g))}
                </span>
              </>
            )}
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
          Pick a gate tool in the toolbar above the plot (R, P, E, Q, G, M) and draw on the plot to
          create populations.
        </p>
      )}
    </div>
  )
}
