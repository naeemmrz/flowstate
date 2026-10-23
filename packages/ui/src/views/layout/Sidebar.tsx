import {
  type ChartDoc,
  type GateDoc,
  type LayoutDoc,
  type LayoutSheet,
  pageDims,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import {
  BarChart3,
  ChartColumn,
  ChartLine,
  Copy,
  LayoutGrid,
  Network,
  Plus,
  Table2,
  Tag,
  Trash2,
  Type,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { IconButton, PanelHeader } from '../../design-system/components'
import { selectedPopAtom } from '../../shell/atoms'
import { treeRows } from '../gating/lib'
import {
  addItemAuto,
  addPlotGrid,
  applyLayoutTemplate,
  createLayout,
  duplicateLayout,
  saveLayoutTemplate,
} from './actions'
import { activeLayoutAtom, activePageAtom, layoutSelectionAtom, strategyOpenAtom } from './atoms'
import {
  chartItemFor,
  labelItemFor,
  overlayItemFor,
  plotItemFor,
  plotTileSize,
  tableItemFor,
  textItem,
} from './items'
import { POP_DRAG_MIME } from './PageCanvas'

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
            <p className="fs-hint">Drag a population onto the page to add its plot.</p>
            <ul className="fs-lay-list" aria-label="Populations">
              <li>
                <PopRow label="All events" pop={null} depth={0} />
              </li>
              {rows.map(({ gate, depth }) => (
                <li key={gate.id}>
                  <PopRow label={gate.name} pop={gate.id} depth={depth + 1} />
                </li>
              ))}
            </ul>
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

function PopRow({ label, pop, depth }: { label: string; pop: string | null; depth: number }) {
  return (
    <button
      type="button"
      className="fs-lay-pop"
      draggable
      style={{ paddingLeft: 8 + depth * 12 }}
      onDragStart={(e) => {
        e.dataTransfer.setData(POP_DRAG_MIME, JSON.stringify({ pop }))
        e.dataTransfer.effectAllowed = 'copy'
      }}
      title="Drag onto the page"
    >
      {label}
    </button>
  )
}
