import {
  type ChartDoc,
  type GateDoc,
  type LayoutDoc,
  type LayoutSheet,
  pageDims,
  scopeSamples,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import {
  ArrowUpRight,
  BarChart3,
  ChartColumn,
  ChartLine,
  Check,
  Copy,
  LayoutGrid,
  Minus,
  Network,
  Plus,
  Table2,
  Tag,
  Trash2,
  Type,
} from 'lucide-react'
import { type MouseEvent, useMemo, useRef, useState } from 'react'
import { IconButton, MiddleName, PanelHeader } from '../../design-system/components'
import { layoutListName } from '../../export/sampleName'
import { selectedPopAtom } from '../../shell/atoms'
import { treeRows } from '../gating/lib'
import {
  addItemAuto,
  addPlotGrid,
  addPlotsAcrossSamples,
  applyLayoutTemplate,
  createLayout,
  duplicateLayout,
  saveLayoutTemplate,
} from './actions'
import {
  acrossSamplesAtom,
  activeLayoutAtom,
  activePageAtom,
  clickTick,
  layoutSelectionAtom,
  layoutToolAtom,
  strategyOpenAtom,
  tickedInScope,
} from './atoms'
import {
  chartItemFor,
  labelItemFor,
  overlayItemFor,
  overlayItemForSamples,
  plotItemFor,
  plotTileSize,
  tableItemFor,
  textItem,
} from './items'
import { POP_DRAG_MIME } from './PageCanvas'
import { ResizableList } from './ResizableList'

export function Sidebar({
  layout,
  full,
  iter,
}: {
  layout: LayoutSheet | null
  full: LayoutDoc | null
  iter: string | null
}) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const [, setActiveLayout] = useAtom(activeLayoutAtom)
  const setPage = useSetAtom(activePageAtom)
  const setActive = (id: string | null) => {
    setActiveLayout(id)
    setPage(null)
  }
  const [, setSelection] = useAtom(layoutSelectionAtom)
  const [strategy, setStrategy] = useAtom(strategyOpenAtom)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [tplName, setTplName] = useState('')
  const [tool, setTool] = useAtom(layoutToolAtom)
  const [ticked, setTicked] = useAtom(acrossSamplesAtom)
  const tickAnchor = useRef<string | null>(null)
  const [tplMode, setTplMode] = useState<'replace' | 'append'>('replace')
  const currentPop = useAtomValue(selectedPopAtom)
  const sample = iter ? doc.samples[iter] : undefined
  const group = layout ? doc.groups[layout.groupId] : undefined
  const gates = useMemo(
    () =>
      group
        ? group.gateOrder.flatMap((id) => (group.gates[id] ? [group.gates[id] as GateDoc] : []))
        : [],
    [group],
  )
  const rows = useMemo(() => treeRows(gates, new Set()), [gates])
  const charts = useMemo(
    () =>
      (doc.chartOrder ?? []).flatMap((id) =>
        doc.charts?.[id] ? [doc.charts[id] as ChartDoc] : [],
      ),
    [doc.chartOrder, doc.charts],
  )

  const scopeIds = useMemo(
    () => (layout ? scopeSamples(doc, layout.groupId, layout.scope) : []),
    [doc, layout],
  )
  const chosen = useMemo(
    () => tickedInScope(ticked, layout?.id, scopeIds),
    [ticked, layout?.id, scopeIds],
  )
  const setChosen = (ids: string[]) => setTicked({ layout: layout?.id ?? null, ids })
  // a click flips one sample; Shift+click sets the run from the last one clicked
  const tick = (e: MouseEvent, id: string) => {
    const anchor =
      tickAnchor.current && scopeIds.includes(tickAnchor.current) ? tickAnchor.current : null
    setChosen(clickTick(chosen, scopeIds, id, anchor, e.shiftKey))
    tickAnchor.current = id
  }
  const addPop = (pop: string | null) => {
    if (!layout) return
    if (chosen.length > 0) setSelection(addPlotsAcrossSamples(layout, doc, chosen, pop))
    else if (sample)
      add(() => ({
        ...plotItemFor(doc, sample, pop, { x: 0, y: 0 }),
        ...plotTileSize(pageDims(layout.page), layout.items),
      }))
  }

  const overlayPop = (pop: string | null) => {
    if (!layout) return
    const item = overlayItemForSamples(doc, chosen, pop)
    if (item)
      setSelection([
        addItemAuto(layout, { ...item, ...plotTileSize(pageDims(layout.page), layout.items) }),
      ])
  }

  const add = (make: () => import('@flowstate/state').LayoutItem) => {
    if (!layout) return
    setSelection([addItemAuto(layout, make())])
  }

  return (
    <aside className="fs-lay-side" aria-label="Layout tools">
      <section>
        <PanelHeader title="Layouts">
          <IconButton
            icon={Plus}
            label="New blank layout"
            testId="layout-new"
            onClick={() => {
              const l = createLayout(
                `Layout ${doc.layoutOrder.length + 1}`,
                layout?.groupId ?? sample?.groupId ?? doc.groupOrder[0] ?? '',
              )
              setActive(l.id)
              setSelection([])
            }}
          />
        </PanelHeader>
        <ul className="fs-lay-list">
          {doc.layoutOrder.map((id) => {
            const l = doc.layouts[id]
            if (!l) return null
            return (
              <li key={id} className={layout?.id === id ? 'is-active' : ''}>
                {renaming === id ? (
                  <input
                    // biome-ignore lint/a11y/noAutofocus: inline rename opens on double-click and must take focus
                    autoFocus
                    defaultValue={l.name}
                    aria-label="Layout name"
                    onBlur={(e) => {
                      dispatch({
                        type: 'updateLayout',
                        id,
                        patch: { name: e.currentTarget.value.trim() || l.name },
                      })
                      setRenaming(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                      if (e.key === 'Escape') setRenaming(null)
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="fs-lay-listbtn"
                    onClick={() => {
                      setActive(id)
                      setSelection([])
                    }}
                    onDoubleClick={() => setRenaming(id)}
                  >
                    {l.name}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
        <button
          type="button"
          className="fs-lay-btn fs-lay-wide"
          data-testid="layout-strategy-side"
          data-strategy-trigger
          title="Add a page plotting every gate on its parent population, in hierarchy order"
          aria-haspopup="dialog"
          aria-expanded={strategy}
          disabled={doc.sampleOrder.length === 0}
          onClick={() => setStrategy((o) => !o)}
        >
          <Network size={13} /> Gating strategy page
        </button>
        {layout && full && (
          <div className="fs-lay-row">
            <button
              type="button"
              className="fs-lay-btn"
              title="Duplicate this layout with all its pages"
              onClick={() => {
                const c = duplicateLayout(full)
                setActive(c.id)
              }}
            >
              <Copy size={13} /> Duplicate
            </button>
            <button
              type="button"
              className="fs-lay-btn"
              onClick={() => {
                dispatch({ type: 'removeLayout', id: layout.id })
                setActive(null)
              }}
            >
              <Trash2 size={13} /> Delete
            </button>
          </div>
        )}
      </section>

      {layout && sample && (
        <>
          <section>
            <header className="fs-lay-sec">Add to page</header>
            <div className="fs-lay-grid">
              <button
                type="button"
                className="fs-lay-btn"
                data-testid="layout-add-plot"
                onClick={() =>
                  add(() => ({
                    ...plotItemFor(doc, sample, null, { x: 0, y: 0 }),
                    ...plotTileSize(pageDims(layout.page), layout.items),
                  }))
                }
              >
                <ChartLine size={13} /> Plot
              </button>
              <button
                type="button"
                className="fs-lay-btn"
                onClick={() =>
                  add(() => ({
                    ...overlayItemFor(doc, sample, null, { x: 0, y: 0 }),
                    ...plotTileSize(pageDims(layout.page), layout.items),
                  }))
                }
              >
                <BarChart3 size={13} /> Overlay
              </button>
              <button
                type="button"
                className="fs-lay-btn"
                onClick={() => add(() => textItem({ x: 0, y: 0 }))}
              >
                <Type size={13} /> Text
              </button>
              <button
                type="button"
                className="fs-lay-btn"
                onClick={() => add(() => tableItemFor(doc, sample, { x: 0, y: 0 }))}
              >
                <Table2 size={13} /> Table
              </button>
              <button
                type="button"
                className="fs-lay-btn"
                onClick={() => add(() => labelItemFor(null, { x: 0, y: 0 }))}
              >
                <Tag size={13} /> Label
              </button>
              <button
                type="button"
                className={`fs-lay-btn${tool === 'arrow' ? ' is-on' : ''}`}
                data-testid="layout-draw-arrow"
                aria-pressed={tool === 'arrow'}
                title="Draw an arrow: press where it starts and drag to where it points (Shift: 15° steps, Esc: cancel)"
                onClick={() => setTool(tool === 'arrow' ? 'select' : 'arrow')}
              >
                <ArrowUpRight size={13} /> Arrow
              </button>
              <button
                type="button"
                className={`fs-lay-btn${tool === 'line' ? ' is-on' : ''}`}
                data-testid="layout-draw-line"
                aria-pressed={tool === 'line'}
                title="Draw a line: press where it starts and drag to where it ends (Shift: 15° steps, Esc: cancel)"
                onClick={() => setTool(tool === 'line' ? 'select' : 'line')}
              >
                <Minus size={13} /> Line
              </button>
              <ChartAdder
                charts={charts}
                onAdd={(id) => add(() => chartItemFor(id, { x: 0, y: 0 }))}
              />
              <button
                type="button"
                className="fs-lay-btn fs-lay-wide"
                data-testid="layout-add-grid"
                title="Add plots of the population selected in Gating and its child populations (up to four), tidied into a grid"
                onClick={() =>
                  setSelection(
                    addPlotGrid(
                      layout,
                      doc,
                      sample,
                      currentPop && group?.gates[currentPop] ? currentPop : null,
                    ),
                  )
                }
              >
                <LayoutGrid size={13} /> 2x2 plots of the population
              </button>
            </div>
          </section>
          <section aria-label="Layout templates">
            <header className="fs-lay-sec">Templates</header>
            <div className="fs-lay-tplform">
              <input
                className="fs-lay-input"
                aria-label="Template name"
                placeholder="Name…"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
              />
              <button
                type="button"
                className="fs-lay-btn"
                data-testid="layout-tpl-save"
                disabled={!tplName.trim() || layout.items.length === 0}
                title="Save this page's items under a name, to apply to any layout"
                onClick={() => {
                  saveLayoutTemplate(layout, tplName.trim())
                  setTplName('')
                }}
              >
                Save as template
              </button>
            </div>
            <ul className="fs-lay-list" aria-label="Layout templates">
              {Object.values(doc.layoutTemplates ?? {}).map((t) => (
                <li key={t.id} className="fs-lay-tpl">
                  <span title={`${t.items.length} items`}>{t.name}</span>
                  {(['replace', 'append'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={`fs-lay-btn${tplMode === mode ? ' is-on' : ''}`}
                      data-testid={`layout-tpl-${mode}`}
                      aria-label={`Apply template ${t.name}: ${mode === 'replace' ? 'Replace' : 'Append'}`}
                      title={
                        mode === 'replace'
                          ? "Apply template: replace this page's items with the template's"
                          : 'Apply template: add its items after the ones on this page'
                      }
                      onClick={() => {
                        setTplMode(mode)
                        setSelection(applyLayoutTemplate(layout, t.id, mode))
                      }}
                    >
                      {mode === 'replace' ? 'Replace' : 'Append'}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="fs-lay-iconbtn"
                    aria-label={`Delete template ${t.name}`}
                    onClick={() => dispatch({ type: 'removeLayoutTemplate', id: t.id })}
                  >
                    <Trash2 size={12} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section className="fs-lay-pops">
            <header className="fs-lay-sec">Populations</header>
            <p className="fs-hint">
              Click or drag a population to add its plot
              {chosen.length > 0
                ? `: one per ticked sample (${chosen.length}), side by side; Overlay puts them on one plot.`
                : '. Tick samples below to add it for several samples at once.'}
            </p>
            <ResizableList storageKey="pops" label="Populations" fallback={220}>
              <ul className="fs-lay-list" aria-label="Populations">
                <li>
                  <PopRow
                    label="All events"
                    pop={null}
                    depth={0}
                    onAdd={addPop}
                    onOverlay={chosen.length > 1 ? overlayPop : undefined}
                  />
                </li>
                {rows.map(({ gate, depth }) => (
                  <li key={gate.id}>
                    <PopRow
                      label={gate.name}
                      pop={gate.id}
                      depth={depth + 1}
                      onAdd={addPop}
                      onOverlay={chosen.length > 1 ? overlayPop : undefined}
                    />
                  </li>
                ))}
              </ul>
            </ResizableList>
            {scopeIds.length > 1 && (
              <fieldset className="fs-lay-samples" data-testid="layout-across-samples">
                <legend className="fs-lay-sec">
                  <span>Samples</span>
                  <span className="fs-lay-pages-tools">
                    <button
                      type="button"
                      className="fs-lay-btn"
                      onClick={() => setChosen([...scopeIds])}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      className="fs-lay-btn"
                      disabled={chosen.length === 0}
                      onClick={() => setChosen([])}
                    >
                      None
                    </button>
                  </span>
                </legend>
                <ResizableList storageKey="samples" label="Samples" fallback={150}>
                  <ul
                    className="fs-lay-list"
                    aria-label="Samples to plot"
                    // arrow keys move between samples (Space ticks, Shift+Space ticks a run)
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
                      const items = [
                        ...e.currentTarget.querySelectorAll<HTMLElement>('.fs-lay-sample'),
                      ]
                      const i = items.indexOf(e.target as HTMLElement)
                      const next = items[i + (e.key === 'ArrowDown' ? 1 : -1)]
                      if (i < 0 || !next) return
                      e.preventDefault()
                      next.focus()
                    }}
                  >
                    {scopeIds.map((id) => {
                      const on = chosen.includes(id)
                      const name = doc.samples[id]?.name ?? id
                      const shown = layoutListName(doc, layout, id, 44)
                      return (
                        <li key={id}>
                          {/* biome-ignore lint/a11y/useSemanticElements: a button, not a native checkbox, so the tick shown is only ever React's (a native one cancelled for Shift+click drifted out of step, issue #61) */}
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={on}
                            // the name as shown, in one piece (its middle-cut parts would read apart)
                            aria-label={shown}
                            className={`fs-lay-sample${on ? ' is-on' : ''}`}
                            data-testid="layout-sample-tick"
                            title={`${name}\nClick to tick; Shift+click ticks a run of samples`}
                            // Shift+click would otherwise select text across the list
                            onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                            onClick={(e) => tick(e, id)}
                          >
                            <span className="fs-lay-tickbox" aria-hidden="true">
                              {on && <Check size={10} strokeWidth={3} />}
                            </span>
                            <MiddleName text={shown} />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </ResizableList>
              </fieldset>
            )}
          </section>
        </>
      )}
    </aside>
  )
}

/** "Chart" in the Add row: a menu of the project's saved charts, disabled with a hint when none. */
function ChartAdder({ charts, onAdd }: { charts: ChartDoc[]; onAdd: (id: string) => void }) {
  if (charts.length === 0)
    return (
      <button
        type="button"
        className="fs-lay-btn"
        data-testid="layout-add-chart"
        disabled
        title="No charts yet: make one in Tables > Charts"
      >
        <ChartColumn size={13} /> Chart
      </button>
    )
  return (
    <select
      className="fs-lay-btn"
      data-testid="layout-add-chart"
      aria-label="Add a chart"
      title="Add a saved chart (Tables > Charts) to the page"
      value=""
      onChange={(e) => {
        if (e.target.value) onAdd(e.target.value)
      }}
    >
      <option value="">Chart…</option>
      {charts.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  )
}

function PopRow({
  label,
  pop,
  depth,
  onAdd,
  onOverlay,
}: {
  label: string
  pop: string | null
  depth: number
  onAdd: (pop: string | null) => void
  onOverlay?: ((pop: string | null) => void) | undefined
}) {
  return (
    <span className="fs-lay-poprow">
      <button
        type="button"
        className="fs-lay-pop"
        draggable
        data-testid="layout-pop"
        onClick={() => onAdd(pop)}
        style={{ paddingLeft: 8 + depth * 12 }}
        onDragStart={(e) => {
          e.dataTransfer.setData(POP_DRAG_MIME, JSON.stringify({ pop }))
          e.dataTransfer.effectAllowed = 'copy'
        }}
        title="Click to add, or drag onto the page"
      >
        {label}
      </button>
      {onOverlay && (
        <button
          type="button"
          className="fs-lay-btn"
          data-testid="layout-pop-overlay"
          title="Overlay this population from every ticked sample on one plot"
          onClick={() => onOverlay(pop)}
        >
          Overlay
        </button>
      )}
    </span>
  )
}
