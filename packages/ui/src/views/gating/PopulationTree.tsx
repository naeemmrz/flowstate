import { gateColor } from '@flowstate/plot-engine'
import { type GateDoc, useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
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
import { FitName } from './SignedName'
import { cutAtom, dropZone, type Place, planMove, siblingStep } from './treeMove'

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
  /**
   * Move a population under another (null = All events), or before / after a sibling. Drops that
   * would make a cycle are refused; the handler says why.
   */
  onMove: (id: string, place: Place) => void
  /** Ctrl+X: mark the gate to move with the next paste. */
  onCut: (id: string) => void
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
  const byId = useMemo(() => new Map(p.gates.map((g) => [g.id, g])), [p.gates])
  const gmap = useMemo(() => Object.fromEntries(p.gates.map((g) => [g.id, g])), [p.gates])
  const gateOrder = useMemo(() => p.gates.map((g) => g.id), [p.gates])
  type Zone = 'before' | 'into' | 'after'
  const [drag, setDrag] = useState<{
    id: string
    over: string | null
    zone: Zone
    ok: boolean
  } | null>(null)
  /** Last row hovered that refused the dragged gate: a release there explains why. */
  const refused = useRef<{ place: Place; at: number } | null>(null)
  /** Where a drop on `target` in `zone` puts the gate: before / after it (as a sibling) or into it. */
  const placeOf = (target: string, zone: Zone): Place => {
    const t = byId.get(target)
    if (!t || zone === 'into') return { parent: target === ROOT ? null : target }
    return zone === 'before'
      ? { parent: t.parent, before: t.id }
      : { parent: t.parent, after: t.id }
  }
  const dropProps = (target: string) => ({
    'data-drop':
      drag && drag.over === target && drag.ok ? (drag.zone === 'into' ? '' : drag.zone) : undefined,
    'data-nodrop': drag && drag.over === target && !drag.ok && drag.id !== target ? '' : undefined,
    onDragOver: (e: React.DragEvent) => {
      if (!drag) return
      const box = e.currentTarget.getBoundingClientRect()
      const zone: Zone = target === ROOT ? 'into' : dropZone(e.clientY - box.top, box.height)
      const place = placeOf(target, zone)
      const plan = planMove(gmap, gateOrder, drag.id, place)
      const ok = !!plan?.ok
      refused.current = plan && !plan.ok ? { place, at: performance.now() } : null
      if (ok) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }
      if (drag.over !== target || drag.ok !== ok || drag.zone !== zone)
        setDrag({ ...drag, over: target, ok, zone })
    },
    onDragLeave: () => {
      if (drag?.over === target) setDrag({ ...drag, over: null, ok: false })
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      const d = drag
      setDrag(null)
      if (!d) return
      const place = placeOf(target, d.zone)
      if (planMove(gmap, gateOrder, d.id, place)?.ok) p.onMove(d.id, place)
    },
  })
  const order = useMemo(() => [ROOT, ...rows.map((r) => r.gate.id)], [rows])
  const refs = useRef(new Map<string, HTMLDivElement>())
  const cut = useAtomValue(cutAtom)

  // Focus follows the selection (a click on the plot, a new gate): one row is "current".
  useEffect(() => {
    setFocusId(p.selectedGate ?? p.viewing ?? ROOT)
  }, [p.selectedGate, p.viewing])
  /** The row that takes Tab: the focused one, or All events when it is hidden in a collapsed branch. */
  const tabId = order.includes(focusId) ? focusId : ROOT
  const treeRef = useRef<HTMLDivElement>(null)
  /** The tree had keyboard focus: a row removed under it (Delete) hands focus to the new current row. */
  const hadFocus = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when the rows change
  useEffect(() => {
    if (hadFocus.current && document.activeElement === document.body)
      refs.current.get(tabId)?.focus()
  }, [order, tabId])

  // A new gate (drawn or made by keyboard) is announced with its count once that is known.
  const [live, setLive] = useState('')
  const known = useRef<Set<string> | null>(null)
  const fresh = useRef<string | null>(null)
  useEffect(() => {
    const ids = new Set(p.gates.map((g) => g.id))
    const prev = known.current
    known.current = ids
    if (!prev) return
    const added = [...ids].filter((id) => !prev.has(id))
    const gone = [...prev].some((id) => !ids.has(id))
    // one gate more and none less: a gate was made (not a sample switch, paste or undo of several)
    fresh.current = added.length === 1 && !gone ? (added[0] ?? null) : fresh.current
  }, [p.gates])
  useEffect(() => {
    const id = fresh.current
    const g = id ? byId.get(id) : undefined
    if (!id || !g) return
    const n = p.counts?.[id]
    if (n === undefined) return
    fresh.current = null
    const parent = g.parent ? (byId.get(g.parent)?.name ?? 'parent') : 'All events'
    setLive(
      `${g.name} created: ${fmtCount(n)} events (${fmtPct(n, g.parent ? p.counts?.[g.parent] : p.total)} of ${parent})`,
    )
  }, [p.counts, p.total, byId])

  /** Type-ahead: letters typed within a second find the next row whose name starts with them. */
  const typed = useRef({ text: '', at: 0 })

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
  /** Move focus and selection together (roving focus: the focused row is the selected one). */
  const go = (id: string | undefined) => {
    if (id === undefined) return
    focus(id)
    if (p.multi.length) p.onMulti([])
    anchor.current = id
    if (id === ROOT) p.onSelectRoot()
    else p.onSelectGate(id)
  }
  const nameOf = (id: string) => (id === ROOT ? 'All events' : (byId.get(id)?.name ?? ''))

  const onKeyDown = (e: KeyboardEvent) => {
    if (editing) return
    const cur = tabId
    const i = order.indexOf(cur)
    const g = byId.get(cur)
    const hasKids = g ? childrenOf(p.gates, g.id).length > 0 : rows.length > 0
    const mod = e.ctrlKey || e.metaKey
    // Alt+Up / Alt+Down: move the gate among its siblings.
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      e.stopPropagation()
      if (!g) return
      const place = siblingStep(gmap, gateOrder, g.id, e.key === 'ArrowUp' ? -1 : 1)
      if (place) p.onMove(g.id, place)
      return
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        e.stopPropagation()
        go(order[Math.min(order.length - 1, i + 1)])
        return
      case 'ArrowUp':
        e.preventDefault()
        e.stopPropagation()
        go(order[Math.max(0, i - 1)])
        return
      case 'Home':
        e.preventDefault()
        e.stopPropagation()
        go(order[0])
        return
      case 'End':
        e.preventDefault()
        e.stopPropagation()
        go(order[order.length - 1])
        return
      case 'ArrowRight':
        e.preventDefault()
        // a closed branch opens; an open one goes to its first child
        if (g && hasKids && collapsed.has(g.id)) toggle(g.id)
        else if (hasKids) go(order[i + 1])
        return
      case 'ArrowLeft':
        e.preventDefault()
        // an open branch closes; otherwise up to the parent
        if (g && hasKids && !collapsed.has(g.id)) toggle(g.id)
        else if (g) go(g.parent ?? ROOT)
        return
      case 'Enter':
        e.preventDefault()
        if (cur === ROOT) p.onSelectRoot()
        else p.onDrill(cur)
        return
      case ' ':
        e.preventDefault()
        if (cur === ROOT) p.onSelectRoot()
        else p.onSelectGate(cur)
        return
      // Handled here, so the global shortcuts for the same keys must not run as well.
      case 'F2':
        if (g) {
          e.preventDefault()
          e.stopPropagation()
          setEditing(g.id)
        }
        return
      case 'Delete':
      case 'Backspace':
        if (g) {
          e.preventDefault()
          e.stopPropagation()
          p.onDelete(g.id)
        }
        return
    }
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'x') {
      if (!g) return
      e.preventDefault()
      e.stopPropagation()
      p.onCut(g.id)
      return
    }
    // Type-ahead on letters; a letter no row starts with is left to the global shortcuts.
    if (mod || e.altKey || e.key.length !== 1 || !/\p{L}/u.test(e.key)) return
    const now = performance.now()
    const t = typed.current
    const text = (now - t.at < 1000 ? t.text : '') + e.key.toLowerCase()
    const from = text.length === 1 ? i + 1 : i
    const n = order.length
    for (let k = 0; k < n; k++) {
      const id = order[(from + k) % n] as string
      if (nameOf(id).toLowerCase().startsWith(text)) {
        e.preventDefault()
        e.stopPropagation()
        typed.current = { text, at: now }
        go(id)
        return
      }
    }
    typed.current = { text: '', at: 0 }
  }

  const parentCount = (g: GateDoc) => (g.parent ? p.counts?.[g.parent] : p.total)

  return (
    <>
      <span className="fs-g-live" role="status" data-testid="gate-announce">
        {live}
      </span>
      <div
        className="fs-g-tree"
        role="tree"
        aria-multiselectable="true"
        aria-label="Populations"
        aria-busy={p.pending}
        ref={treeRef}
        onKeyDown={onKeyDown}
        onFocus={() => {
          hadFocus.current = true
        }}
        onBlur={(e) => {
          // focus moved elsewhere (not lost with a removed row)
          if (e.relatedTarget && !treeRef.current?.contains(e.relatedTarget as Node))
            hadFocus.current = false
        }}
      >
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard handling lives on the tree container (roving focus) */}
        <div
          role="treeitem"
          aria-level={1}
          aria-label={`All events, ${fmtCount(p.total)} events`}
          aria-expanded={rows.length > 0 ? true : undefined}
          aria-selected={
            p.multi.length > 0
              ? p.multi.includes(ROOT)
              : p.selectedGate === null && p.viewing === null
          }
          aria-current={p.viewing === null ? 'true' : undefined}
          tabIndex={tabId === ROOT ? 0 : -1}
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
          // a population opened with Enter (no gate selected) is the current row too
          const isSel =
            p.multi.length > 0
              ? p.multi.includes(g.id)
              : p.selectedGate === g.id ||
                !!p.selectedGates?.includes(g.id) ||
                (p.selectedGate === null && p.viewing === g.id)
          const n = p.counts?.[g.id]
          const pct = fmtPct(n, parentCount(g))
          const notes = [
            p.missing?.has(g.id) ? `needs ${p.missing.get(g.id)?.join(', ')}` : '',
            p.tailored.has(g.id) ? 'edited for this sample' : '',
            cut?.id === g.id ? 'cut, paste to move' : '',
          ].filter(Boolean)
          const color = g.color ?? gateColor(k)
          const wait = waiting.get(g.id)
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard handling lives on the tree container (roving focus)
            <div
              key={g.id}
              role="treeitem"
              aria-level={depth + 2}
              aria-label={`${g.name}, ${wait ? (wait.failed ? 'no count' : 'computing') : `${fmtCount(n)} events, ${pct}`}${notes.length ? `, ${notes.join(', ')}` : ''}`}
              aria-selected={isSel}
              aria-expanded={kids ? !collapsed.has(g.id) : undefined}
              aria-current={p.viewing === g.id ? 'true' : undefined}
              tabIndex={tabId === g.id ? 0 : -1}
              ref={(el) => {
                if (el) refs.current.set(g.id, el)
                else refs.current.delete(g.id)
              }}
              className="fs-g-row"
              data-selected={isSel ? '' : undefined}
              data-cut={cut?.id === g.id ? '' : undefined}
              data-viewing={p.viewing === g.id ? '' : undefined}
              data-testid={`tree-${g.name}`}
              // full steps for the first four levels, half steps below: deep quadrant rows keep
              // room for their names (a name box of 62 px cut "CD4⁺ CD8⁻" to "…4⁺ …8⁻")
              style={{ paddingLeft: 8 + Math.min(depth, 4) * 14 + Math.max(0, depth - 4) * 7 }}
              draggable={editing !== g.id}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', g.name)
                setDrag({ id: g.id, over: null, zone: 'into', ok: false })
              }}
              onDragEnd={(e) => {
                setDrag(null)
                const r = refused.current
                refused.current = null
                // Dropped on a row that refused it (its own subpopulation): say why.
                if (r && e.dataTransfer.dropEffect === 'none' && performance.now() - r.at < 300)
                  p.onMove(g.id, r.place)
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
                aria-hidden={kids ? undefined : true}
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
                      // the box loses focus as it closes: without this mark its blur would
                      // commit the same name a second time, an undo step that changes nothing
                      e.currentTarget.dataset.done = '1'
                      p.onRename(g.id, e.currentTarget.value)
                      setEditing(null)
                      refs.current.get(g.id)?.focus()
                    }
                    if (e.key === 'Escape') {
                      e.currentTarget.dataset.done = '1'
                      setEditing(null)
                      refs.current.get(g.id)?.focus()
                    }
                  }}
                  onBlur={(e) => {
                    if (editing === g.id && e.currentTarget.dataset.done !== '1')
                      p.onRename(g.id, e.currentTarget.value)
                    setEditing(null)
                  }}
                />
              ) : (
                <FitName className="fs-g-rowname" name={g.name} tip={g.name} />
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
                  <span className="fs-g-rowcount fs-num">{fmtCount(n)}</span>
                  <span className="fs-g-rowpct fs-num">{pct}</span>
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
            Pick a gate tool in the toolbar above the plot (R, P, E, Q, G, M) and draw on the plot
            to create populations.
          </p>
        )}
      </div>
    </>
  )
}
