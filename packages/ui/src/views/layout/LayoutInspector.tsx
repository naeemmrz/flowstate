import type { Dim, ParamInfo, TransformSpec } from '@flowstate/schemas'
import {
  type ColorMapName,
  type LayoutItem,
  type LayoutOverlayItem,
  type LayoutPlotItem,
  type LayoutSheet,
  type LayoutStat,
  type LayoutTableItem,
  type PageSizeName,
  type PlotKind,
  pageDims,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { type ReactNode, useId, useState } from 'react'
import { COLOR_MAP_LABELS } from '../../export'
import { defaultTransformFor, paramLabel, TRANSFORM_LABELS, treeRows } from '../gating/lib'
import { patchItem, removeItems, setItems } from './actions'
import { layoutSelectionAtom, PDF_AUTHOR_KEY, pdfAuthorAtom, store } from './atoms'
import { OKABE } from './palette'
import { useActive } from './useActive'

function Field({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  return (
    <div className="fs-lay-field">
      <label htmlFor={id}>{label}</label>
      <div id={id}>{children}</div>
    </div>
  )
}

/** Number field: values below `min` are never stored (on blur the field settles at `min`). */
function Num({
  label,
  value,
  onChange,
  min,
  step = 1,
}: {
  label: string
  value: number
  onChange: (v: number) => void
  min?: number
  step?: number
}) {
  const shown = Number.isFinite(value) ? Math.round(value * 100) / 100 : 0
  const [draft, setDraft] = useState<string | null>(null)
  const ok = (v: number) => Number.isFinite(v) && (min === undefined || v >= min)
  return (
    <label className="fs-lay-num">
      <span>{label}</span>
      <input
        type="number"
        value={draft ?? shown}
        min={min}
        step={step}
        aria-invalid={draft !== null && !ok(Number.parseFloat(draft))}
        onChange={(e) => {
          setDraft(e.target.value)
          const v = Number.parseFloat(e.target.value)
          if (ok(v)) onChange(v)
        }}
        onBlur={() => {
          const v = Number.parseFloat(draft ?? '')
          if (draft !== null && !ok(v) && min !== undefined && Number.isFinite(v)) onChange(min)
          setDraft(null)
        }}
      />
    </label>
  )
}

const KINDS: PlotKind[] = ['density', 'contour', 'dot', 'histogram']
const STAT_OPTIONS: LayoutStat[] = [
  'count',
  'percent_parent',
  'percent_total',
  'median',
  'mean',
  'geomean',
  'cv',
  'sd',
  'min',
  'max',
]
const COLOR_MAPS = Object.keys(COLOR_MAP_LABELS) as ColorMapName[]

function ParamSelect({
  params,
  value,
  onChange,
  allowNone,
}: {
  params: ParamInfo[]
  value: string
  onChange: (v: string) => void
  allowNone?: boolean | undefined
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Parameter">
      {allowNone && <option value="">None (histogram)</option>}
      {params.map((p) => (
        <option key={p.name} value={p.name}>
          {paramLabel(p)}
        </option>
      ))}
    </select>
  )
}

function DimEditor({
  label,
  dim,
  params,
  sampleId,
  allowNone,
  onChange,
}: {
  label: string
  dim: Dim | null
  params: ParamInfo[]
  sampleId: string
  allowNone?: boolean | undefined
  onChange: (d: Dim | null) => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const p = dim ? params.find((q) => q.name === dim.param) : undefined
  return (
    <Field label={label}>
      <ParamSelect
        params={params}
        value={dim?.param ?? ''}
        allowNone={allowNone}
        onChange={(v) => {
          if (!v) return onChange(null)
          onChange({ param: v, transform: transformFor(doc, sampleId, v) })
        }}
      />
      {dim && (
        <select
          aria-label={`${label} scale`}
          value={dim.transform.type}
          onChange={(e) =>
            onChange({
              ...dim,
              transform: defaultTransformFor(e.target.value as TransformSpec['type'], p),
            })
          }
        >
          {Object.entries(TRANSFORM_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      )}
    </Field>
  )
}

function PopSelect({
  layout,
  value,
  onChange,
}: {
  layout: LayoutSheet
  value: string | null
  onChange: (v: string | null) => void
}) {
  const group = useWorkspace((s) => s.doc.groups[layout.groupId])
  const gates = group
    ? group.gateOrder.flatMap((id) => (group.gates[id] ? [group.gates[id]] : []))
    : []
  const rows = treeRows(gates, new Set())
  return (
    <select
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || null)}
      aria-label="Population"
    >
      <option value="">All events</option>
      {rows.map(({ gate, depth }) => (
        <option key={gate.id} value={gate.id}>
          {`${'· '.repeat(depth)}${gate.name}`}
        </option>
      ))}
    </select>
  )
}

function Geometry({ layout, item }: { layout: LayoutSheet; item: LayoutItem }) {
  const set = (k: 'x' | 'y' | 'w' | 'h') => (v: number) =>
    patchItem(layout, item.id, { [k]: k === 'w' || k === 'h' ? Math.max(20, v) : v })
  return (
    <div className="fs-lay-numgrid">
      <Num label="X" value={item.x} onChange={set('x')} />
      <Num label="Y" value={item.y} onChange={set('y')} />
      <Num label="W" value={item.w} onChange={set('w')} min={20} />
      <Num label="H" value={item.h} onChange={set('h')} min={20} />
    </div>
  )
}

function PlotEditor({
  layout,
  item,
  params,
  sampleId,
}: {
  layout: LayoutSheet
  item: LayoutPlotItem
  params: ParamInfo[]
  sampleId: string
}) {
  const patch = (p: Record<string, unknown>) => patchItem(layout, item.id, p)
  return (
    <>
      <Field label="Population">
        <PopSelect
          layout={layout}
          value={item.population}
          onChange={(v) => patch({ population: v })}
        />
      </Field>
      <DimEditor
        label="X axis"
        dim={item.x_dim}
        params={params}
        sampleId={sampleId}
        onChange={(d) => d && patch({ x_dim: d, xRange: null })}
      />
      <DimEditor
        label="Y axis"
        dim={item.y_dim}
        params={params}
        sampleId={sampleId}
        allowNone
        onChange={(d) =>
          patch({
            y_dim: d,
            yRange: null,
            plotKind:
              d === null ? 'histogram' : item.plotKind === 'histogram' ? 'density' : item.plotKind,
          })
        }
      />
      <Field label="Plot type">
        <select
          value={item.y_dim === null ? 'histogram' : item.plotKind}
          onChange={(e) => patch({ plotKind: e.target.value })}
          aria-label="Plot type"
        >
          {KINDS.filter((k) => item.y_dim !== null || k === 'histogram').map((k) => (
            <option key={k} value={k}>
              {k[0]?.toUpperCase()}
              {k.slice(1)}
            </option>
          ))}
        </select>
      </Field>
      {item.y_dim !== null && (item.plotKind === 'dot' || item.plotKind === 'density') && (
        <>
          <Num
            label="Point size"
            value={item.dotSize ?? layout.style.dotSize}
            min={0.2}
            step={0.1}
            onChange={(v) => patch({ dotSize: Math.max(0.2, v) })}
          />
          <Field label="Point shape">
            <select
              value={item.pointShape ?? layout.style.pointShape ?? 'circle'}
              onChange={(e) => patch({ pointShape: e.target.value })}
              aria-label="Point shape"
              title="Shape of points in dot and density plots"
            >
              <option value="circle">Circle</option>
              <option value="square">Square</option>
            </select>
          </Field>
        </>
      )}
      <Field label="Title">
        <input
          type="text"
          value={item.title ?? ''}
          placeholder="Automatic"
          aria-label="Title"
          onChange={(e) => patch({ title: e.target.value === '' ? null : e.target.value })}
        />
        <label className="fs-lay-check">
          <input
            type="checkbox"
            checked={item.title === ''}
            onChange={(e) => patch({ title: e.target.checked ? '' : null })}
          />{' '}
          No title
        </label>
      </Field>
      <Field label="Sample">
        <SampleSelect value={item.sample} onChange={(v) => patch({ sample: v })} />
      </Field>
    </>
  )
}

function SampleSelect({
  value,
  onChange,
}: {
  value: string | null
  onChange: (v: string | null) => void
}) {
  const doc = useWorkspace((s) => s.doc)
  return (
    <select
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || null)}
      aria-label="Sample"
    >
      <option value="">Page’s sample</option>
      {doc.sampleOrder.map((id) => (
        <option key={id} value={id}>
          {doc.samples[id]?.name ?? id}
        </option>
      ))}
    </select>
  )
}

function OverlayEditor({
  layout,
  item,
  params,
  sampleId,
}: {
  layout: LayoutSheet
  item: LayoutOverlayItem
  params: ParamInfo[]
  sampleId: string
}) {
  const patch = (p: Record<string, unknown>) => patchItem(layout, item.id, p)
  const setSeries = (i: number, s: Partial<LayoutOverlayItem['series'][number]>) =>
    patch({ series: item.series.map((x, k) => (k === i ? { ...x, ...s } : x)) })
  return (
    <>
      <DimEditor
        label="Parameter"
        dim={item.x_dim}
        params={params}
        sampleId={sampleId}
        onChange={(d) => d && patch({ x_dim: d, xRange: null })}
      />
      <Field label="Title">
        <input
          type="text"
          value={item.title ?? ''}
          placeholder="Automatic"
          aria-label="Title"
          onChange={(e) => patch({ title: e.target.value === '' ? null : e.target.value })}
        />
      </Field>
      <Field label="Legend">
        <select
          value={item.legend ?? 'inside'}
          onChange={(e) => patch({ legend: e.target.value })}
          aria-label="Legend position"
          title="Show the legend inside the plot or outside it at the top right"
        >
          <option value="inside">Inside plot</option>
          <option value="outside">Outside (top right)</option>
        </select>
      </Field>
      <h4 className="fs-lay-h">Series</h4>
      {item.series.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: series have no ids and are edited in place
        <div className="fs-lay-series" key={i}>
          <PopSelect
            layout={layout}
            value={s.population}
            onChange={(v) => setSeries(i, { population: v })}
          />
          <SampleSelect value={s.sample} onChange={(v) => setSeries(i, { sample: v })} />
          <fieldset className="fs-lay-swatches" aria-label="Series colour">
            {OKABE.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={s.color === c}
                aria-label={c}
                className={`fs-lay-swatch${s.color === c ? ' is-on' : ''}`}
                style={{ background: c }}
                onClick={() => setSeries(i, { color: c })}
              />
            ))}
          </fieldset>
          <input
            type="text"
            value={s.label ?? ''}
            placeholder="Legend label"
            aria-label="Legend label"
            onChange={(e) => setSeries(i, { label: e.target.value || null })}
          />
          <button
            type="button"
            className="fs-lay-btn"
            disabled={item.series.length < 2}
            onClick={() => patch({ series: item.series.filter((_, k) => k !== i) })}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="fs-lay-btn"
        disabled={item.series.length >= 8}
        onClick={() =>
          patch({
            series: [
              ...item.series,
              {
                sample: null,
                population: null,
                color: OKABE[item.series.length % OKABE.length] as string,
                label: null,
              },
            ],
          })
        }
      >
        Add series
      </button>
    </>
  )
}

function TableEditor({
  layout,
  item,
  params,
}: {
  layout: LayoutSheet
  item: LayoutTableItem
  params: ParamInfo[]
}) {
  const group = useWorkspace((s) => s.doc.groups[layout.groupId])
  const patch = (p: Record<string, unknown>) => patchItem(layout, item.id, p)
  const gates = group
    ? group.gateOrder.flatMap((id) => (group.gates[id] ? [group.gates[id]] : []))
    : []
  const toggle = <T,>(list: T[], v: T): T[] =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v]
  return (
    <>
      <Field label="Statistics">
        <div className="fs-lay-checks">
          {STAT_OPTIONS.map((s) => (
            <label key={s} className="fs-lay-check">
              <input
                type="checkbox"
                checked={item.stats.includes(s)}
                onChange={() => patch({ stats: toggle(item.stats, s) })}
              />{' '}
              {s.replace('_', ' ')}
            </label>
          ))}
        </div>
      </Field>
      <Field label="Parameter">
        <ParamSelect
          params={params}
          value={
            item.param ??
            params.find((p) => p.kind === 'fluor' || p.kind === 'mass')?.name ??
            params[0]?.name ??
            ''
          }
          onChange={(v) => patch({ param: v })}
        />
      </Field>
      <Field label="Populations">
        <div className="fs-lay-checks">
          <label className="fs-lay-check">
            <input
              type="checkbox"
              checked={item.populations.includes(null)}
              onChange={() => patch({ populations: toggle(item.populations, null) })}
            />{' '}
            All events
          </label>
          {gates.map((g) => (
            <label key={g.id} className="fs-lay-check">
              <input
                type="checkbox"
                checked={item.populations.includes(g.id)}
                onChange={() => patch({ populations: toggle(item.populations, g.id) })}
              />{' '}
              {g.name}
            </label>
          ))}
        </div>
      </Field>
      <Num
        label="Font size"
        value={item.fontSize}
        min={5}
        onChange={(v) => patch({ fontSize: v })}
      />
      <Field label="Sample">
        <SampleSelect value={item.sample} onChange={(v) => patch({ sample: v })} />
      </Field>
    </>
  )
}

function ItemEditor({
  layout,
  item,
  sampleId,
  params,
}: {
  layout: LayoutSheet
  item: LayoutItem
  sampleId: string
  params: ParamInfo[]
}) {
  const patch = (p: Record<string, unknown>) => patchItem(layout, item.id, p)
  return (
    <>
      <header className="fs-lay-ih">
        <strong>
          {item.kind[0]?.toUpperCase()}
          {item.kind.slice(1)}
        </strong>
        <button type="button" className="fs-lay-btn" onClick={() => removeItems(layout, [item.id])}>
          Delete
        </button>
      </header>
      <Geometry layout={layout} item={item} />
      {item.kind === 'plot' && (
        <PlotEditor layout={layout} item={item} params={params} sampleId={sampleId} />
      )}
      {item.kind === 'overlay' && (
        <OverlayEditor layout={layout} item={item} params={params} sampleId={sampleId} />
      )}
      {item.kind === 'table' && <TableEditor layout={layout} item={item} params={params} />}
      {item.kind === 'text' && (
        <>
          <Field label="Text">
            <textarea
              rows={4}
              value={item.text}
              aria-label="Text"
              onChange={(e) => patch({ text: e.target.value })}
            />
            <span className="fs-hint">
              Tokens: {'{sample}'} {'{group}'} {'{layout}'} {'{date}'}
            </span>
          </Field>
          <Num
            label="Font size"
            value={item.fontSize}
            min={5}
            onChange={(v) => patch({ fontSize: v })}
          />
          <Field label="Style">
            <label className="fs-lay-check">
              <input
                type="checkbox"
                checked={item.bold}
                onChange={(e) => patch({ bold: e.target.checked })}
              />{' '}
              Bold
            </label>
            <select
              value={item.align}
              aria-label="Alignment"
              onChange={(e) => patch({ align: e.target.value })}
            >
              <option value="left">Left</option>
              <option value="center">Centre</option>
              <option value="right">Right</option>
            </select>
            <input
              type="color"
              value={item.color}
              aria-label="Text colour"
              onChange={(e) => patch({ color: e.target.value })}
            />
          </Field>
        </>
      )}
      {item.kind === 'label' && (
        <>
          <Field label="Population">
            <PopSelect
              layout={layout}
              value={item.population}
              onChange={(v) => patch({ population: v })}
            />
          </Field>
          <Num
            label="Font size"
            value={item.fontSize}
            min={5}
            onChange={(v) => patch({ fontSize: v })}
          />
          <Field label="Sample">
            <SampleSelect value={item.sample} onChange={(v) => patch({ sample: v })} />
          </Field>
        </>
      )}
    </>
  )
}

/** Author written into exported PDFs; a preference of this browser, not of the layout. */
function AuthorField() {
  const [author, setAuthor] = useAtom(pdfAuthorAtom)
  return (
    <input
      type="text"
      value={author}
      placeholder="Name written into PDF exports"
      aria-label="PDF author"
      onChange={(e) => {
        setAuthor(e.target.value)
        store(PDF_AUTHOR_KEY, e.target.value)
      }}
    />
  )
}

function PageSettings({ layout }: { layout: LayoutSheet }) {
  const dispatch = useWorkspace((s) => s.dispatch)
  const setStyle = (p: Partial<LayoutSheet['style']>) =>
    dispatch(
      { type: 'updateLayout', id: layout.id, patch: { style: { ...layout.style, ...p } } },
      `layout-style-${layout.id}-${Object.keys(p).join(',')}`,
    )
  const setPage = (p: Partial<LayoutSheet['page']>) => {
    const page = { ...layout.page, ...p }
    const d = pageDims(page)
    dispatch(
      {
        type: 'updateLayout',
        id: layout.id,
        patch: { page: { ...page, width: d.width, height: d.height } },
      },
      `layout-page-${layout.id}`,
    )
  }
  const s = layout.style
  return (
    <>
      <header className="fs-lay-ih">
        <strong>Page and style</strong>
      </header>
      <Field label="Name">
        <input
          type="text"
          value={layout.name}
          aria-label="Layout name"
          onChange={(e) =>
            dispatch(
              { type: 'updateLayout', id: layout.id, patch: { name: e.target.value } },
              `layout-name-${layout.id}`,
            )
          }
        />
      </Field>
      <Field label="Page">
        <select
          value={layout.page.size}
          aria-label="Page size"
          onChange={(e) => setPage({ size: e.target.value as PageSizeName })}
        >
          <option value="a4">A4</option>
          <option value="letter">Letter</option>
          <option value="16:9">16:9 slide</option>
          <option value="custom">Custom</option>
        </select>
      </Field>
      {layout.page.size === 'custom' && (
        <div className="fs-lay-numgrid">
          <Num
            label="Width pt"
            value={layout.page.width}
            min={100}
            onChange={(v) => setPage({ width: v })}
          />
          <Num
            label="Height pt"
            value={layout.page.height}
            min={100}
            onChange={(v) => setPage({ height: v })}
          />
        </div>
      )}
      <Field label="Colour map">
        <select
          value={s.colorMap}
          aria-label="Colour map"
          onChange={(e) => setStyle({ colorMap: e.target.value as ColorMapName })}
        >
          {COLOR_MAPS.map((c) => (
            <option key={c} value={c}>
              {COLOR_MAP_LABELS[c]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Font">
        <select
          value={s.fontFamily}
          aria-label="Font"
          onChange={(e) => setStyle({ fontFamily: e.target.value })}
        >
          <option value="Helvetica, Arial, sans-serif">Helvetica / Arial</option>
          <option value="Times, 'Times New Roman', serif">Times</option>
          <option value="Courier, 'Courier New', monospace">Courier</option>
        </select>
      </Field>
      <div className="fs-lay-numgrid">
        <Num
          label="Axis label"
          value={s.axisFont}
          min={5}
          onChange={(v) => setStyle({ axisFont: v })}
        />
        <Num
          label="Tick label"
          value={s.tickFont}
          min={4}
          onChange={(v) => setStyle({ tickFont: v })}
        />
        <Num
          label="Gate label"
          value={s.gateLabelFont}
          min={4}
          onChange={(v) => setStyle({ gateLabelFont: v })}
        />
        <Num
          label="Point size"
          value={s.dotSize}
          min={0.2}
          step={0.1}
          onChange={(v) => setStyle({ dotSize: v })}
        />
        <Field label="Point shape">
          <select
            value={s.pointShape ?? 'circle'}
            onChange={(e) => setStyle({ pointShape: e.target.value as 'circle' | 'square' })}
            aria-label="Default point shape"
          >
            <option value="circle">Circle</option>
            <option value="square">Square</option>
          </select>
        </Field>
      </div>
      <Field label="PDF author">
        <AuthorField />
      </Field>
      <label className="fs-lay-check">
        <input
          type="checkbox"
          checked={s.showGates}
          onChange={(e) => setStyle({ showGates: e.target.checked })}
        />{' '}
        Show gates
      </label>
      <label className="fs-lay-check">
        <input
          type="checkbox"
          checked={s.showGateLabels}
          onChange={(e) => setStyle({ showGateLabels: e.target.checked })}
        />{' '}
        Show gate labels
      </label>
    </>
  )
}

/** Contextual properties for the layout view; rendered inside the shell Inspector. */
export function LayoutInspector() {
  const { layout, iter, sample } = useActive()
  const selection = useAtomValue(layoutSelectionAtom)
  if (!layout || !iter || !sample) {
    return <p className="fs-hint">Create a layout, then select an item on the page to edit it.</p>
  }
  const items = layout.items.filter((i) => selection.includes(i.id))
  if (items.length === 1 && items[0]) {
    return (
      <div className="fs-lay-insp">
        <ItemEditor layout={layout} item={items[0]} sampleId={iter} params={sample.params} />
      </div>
    )
  }
  if (items.length > 1) {
    return (
      <div className="fs-lay-insp">
        <header className="fs-lay-ih">
          <strong>{items.length} items selected</strong>
          <button
            type="button"
            className="fs-lay-btn"
            onClick={() => removeItems(layout, selection)}
          >
            Delete
          </button>
        </header>
        <p className="fs-hint">Use the toolbar to align, distribute or reorder them.</p>
      </div>
    )
  }
  return (
    <div className="fs-lay-insp">
      <PageSettings layout={layout} />
      <button
        type="button"
        className="fs-lay-btn"
        onClick={() => setItems(layout, [])}
        disabled={layout.items.length === 0}
      >
        Clear page
      </button>
    </div>
  )
}
