import type { Dim, ParamInfo, TransformSpec } from '@flowstate/schemas'
import {
  CONTOUR_LIMITS,
  type ColorMapName,
  type ContourOptions,
  type HistNorm,
  type LayoutChartItem,
  type LayoutItem,
  type LayoutLineItem,
  type LayoutOverlayItem,
  type LayoutPlotItem,
  type LayoutSheet,
  type LayoutStat,
  type LayoutTableItem,
  missingChartText,
  type PageSizeName,
  type PlotKind,
  pageDims,
  resolveContour,
  scopeGroups,
  scopeSamples,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useAtomValue } from 'jotai'
import { Fragment, type ReactNode, useEffect, useId, useState } from 'react'
import {
  COLOR_MAP_LABELS,
  colorMapLabel,
  layoutNameTrim,
  normalizeColorMap,
  TEXT_TOKENS,
  tableHeightFor,
  tableRowHeight,
  trimSampleName,
  unknownTokens,
} from '../../export'
import { defaultTransformFor, paramLabel, TRANSFORM_LABELS, treeRows } from '../gating/lib'
import { shortName } from '../tables/compute'
import { patchItem, patchItems, removeItems, setGroupBox, setItems } from './actions'
import { layoutSelectionAtom, PDF_AUTHOR_KEY, pdfAuthorAtom, store } from './atoms'
import { bounds } from './geometry'
import { growTable, oneSampleOf, sampleSwitch } from './items'
import { formatLimit, limitError, parseLimit } from './limits'
import { MAX_SERIES, SERIES_COLORS } from './palette'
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

/** The allowed values of a number field, for its message. */
function rangeText(min?: number, max?: number, integer?: boolean): string {
  const what = integer ? 'a whole number' : 'a number'
  if (min !== undefined && max !== undefined) return `Enter ${what} from ${min} to ${max}`
  if (min !== undefined) return `Enter ${what} of at least ${min}`
  if (max !== undefined) return `Enter ${what} up to ${max}`
  return `Enter ${what}`
}

/**
 * Number field: invalid values are never stored. While the typed value is out of range (or not a
 * whole number where one is needed) the field is marked invalid with a message; on blur it settles
 * at the nearest allowed value.
 */
function Num({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  integer,
  title,
}: {
  label: string
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  integer?: boolean
  title?: string
}) {
  const shown = Number.isFinite(value) ? Math.round(value * 100) / 100 : 0
  const [draft, setDraft] = useState<string | null>(null)
  const msgId = useId()
  const ok = (v: number) =>
    Number.isFinite(v) &&
    (!integer || Number.isInteger(v)) &&
    (min === undefined || v >= min) &&
    (max === undefined || v <= max)
  // A stored value that differs from a valid draft was changed elsewhere (a text item growing to
  // fit, say): show it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reacts to the stored value only
  useEffect(() => {
    setDraft((d) => {
      const v = d === null ? Number.NaN : Number(d)
      return d !== null && ok(v) && Math.abs(v - shown) > 0.005 ? null : d
    })
  }, [shown])
  const bad = draft !== null && draft.trim() !== '' && !ok(Number(draft))
  return (
    <label className="fs-lay-num" title={title}>
      <span>{label}</span>
      <input
        type="number"
        value={draft ?? shown}
        min={min}
        max={max}
        step={step}
        aria-invalid={bad}
        aria-describedby={bad ? msgId : undefined}
        onChange={(e) => {
          setDraft(e.target.value)
          const v = Number(e.target.value)
          if (e.target.value.trim() !== '' && ok(v)) onChange(v)
        }}
        onBlur={() => {
          const v = Number(draft ?? '')
          if (draft !== null && draft.trim() !== '' && !ok(v) && Number.isFinite(v)) {
            let c = integer ? Math.round(v) : v
            if (min !== undefined) c = Math.max(min, c)
            if (max !== undefined) c = Math.min(max, c)
            onChange(c)
          }
          setDraft(null)
        }}
      />
      {bad && (
        <small id={msgId} className="fs-lay-err" role="alert">
          {rangeText(min, max, integer)}
        </small>
      )}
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
const COLOR_MAPS = Object.keys(COLOR_MAP_LABELS) as Exclude<ColorMapName, 'rainbow'>[]

/** Contour plot options (levels, smoothing, outlier dots, line width, colour, fill). */
function ContourFields({
  value,
  onChange,
}: {
  value: Required<ContourOptions>
  onChange: (patch: ContourOptions) => void
}) {
  return (
    <fieldset className="fs-lay-contour" aria-label="Contour options" data-testid="contour-options">
      <legend>Contour plots</legend>
      <Num
        label="Levels"
        value={value.contourLevels}
        min={CONTOUR_LIMITS.levels[0]}
        max={CONTOUR_LIMITS.levels[1]}
        integer
        title="Number of contour levels (3 to 20)"
        onChange={(v) => onChange({ contourLevels: v })}
      />
      <Num
        label="Smoothing"
        value={value.contourSmooth}
        min={CONTOUR_LIMITS.smooth[0]}
        max={CONTOUR_LIMITS.smooth[1]}
        step={0.5}
        title="Blur in density bins (0 to 4)"
        onChange={(v) => onChange({ contourSmooth: v })}
      />
      <Num
        label="Line width"
        value={value.contourWidth}
        min={CONTOUR_LIMITS.width[0]}
        max={CONTOUR_LIMITS.width[1]}
        step={0.1}
        title="Line width in points (0.5 to 3)"
        onChange={(v) => onChange({ contourWidth: v })}
      />
      <Field label="Line colour">
        <select
          value={value.contourColorBy}
          aria-label="Contour colour"
          onChange={(e) => onChange({ contourColorBy: e.target.value as 'single' | 'level' })}
        >
          <option value="single">Single colour</option>
          <option value="level">By level</option>
        </select>
      </Field>
      <Check
        label="Outliers as dots"
        value={value.contourOutliers}
        title="Show events below the lowest level as dots"
        testId="contour-outliers"
        onChange={(v) => onChange({ contourOutliers: v })}
      />
      <Check
        label="Filled contours"
        value={value.contourFill}
        testId="contour-fill"
        onChange={(v) => onChange({ contourFill: v })}
      />
    </fieldset>
  )
}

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
      {/* the parameter really plotted, also when this sample's list lacks it */}
      {value !== '' && !params.some((p) => p.name === value) && (
        <option value={value}>{value}</option>
      )}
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
          {`${'· '.repeat(depth)}${group ? shortName(group.gates, gate.id) : gate.name}`}
        </option>
      ))}
    </select>
  )
}

function Geometry({ layout, item }: { layout: LayoutSheet; item: LayoutItem }) {
  const set = (k: 'x' | 'y' | 'w' | 'h') => (v: number) =>
    patchItem(layout, item.id, { [k]: k === 'w' || k === 'h' ? Math.max(20, v) : v, placed: true })
  const line = item.kind === 'line'
  return (
    <>
      <div className="fs-lay-numgrid">
        <Num label="X" value={item.x} onChange={set('x')} />
        <Num label="Y" value={item.y} onChange={set('y')} />
        <Num label={line ? 'Length' : 'W'} value={item.w} onChange={set('w')} min={20} />
        {!line && <Num label="H" value={item.h} onChange={set('h')} min={20} />}
      </div>
      <Rotation layout={layout} items={[item]} />
    </>
  )
}

/** Turn of the items in degrees clockwise about their centres, with quarter-turn buttons. */
function Rotation({ layout, items }: { layout: LayoutSheet; items: LayoutItem[] }) {
  const ids = items.map((i) => i.id)
  const value = common(items.map((i) => i.rotation ?? 0))
  const turn = (to: (r: number) => number) => {
    for (const it of items)
      patchItem(layout, it.id, { rotation: norm(to(it.rotation ?? 0)) }, `layout-rotate-${it.id}`)
  }
  return (
    <div className="fs-lay-rotation">
      <Num
        label="Rotate °"
        value={value === 'mixed' ? 0 : value}
        step={5}
        title="Turn clockwise about the centre, in degrees (also: drag the round handle above the item)"
        onChange={(v) => patchItems(layout, ids, { rotation: norm(v) })}
      />
      <button
        type="button"
        className="fs-lay-btn"
        data-testid="layout-rotate-left"
        title="Turn 90° anticlockwise"
        onClick={() => turn((r) => r - 90)}
      >
        ↺ 90°
      </button>
      <button
        type="button"
        className="fs-lay-btn"
        data-testid="layout-rotate-right"
        title="Turn 90° clockwise"
        onClick={() => turn((r) => r + 90)}
      >
        ↻ 90°
      </button>
    </div>
  )
}

/** An angle in degrees brought into 0 to 360. */
const norm = (a: number) => Math.round((((a % 360) + 360) % 360) * 10) / 10

function LineEditor({ layout, item }: { layout: LayoutSheet; item: LayoutLineItem }) {
  const patch = (p: Record<string, unknown>) => patchItem(layout, item.id, p)
  return (
    <>
      <Field label="Arrow heads">
        <select
          value={item.head}
          aria-label="Arrow heads"
          data-testid="layout-line-head"
          onChange={(e) => patch({ head: e.target.value })}
        >
          <option value="end">Arrow at the end</option>
          <option value="start">Arrow at the start</option>
          <option value="both">Arrow at both ends</option>
          <option value="none">None (a line)</option>
        </select>
      </Field>
      <Num
        label="Thickness"
        value={item.strokeWidth}
        min={0.25}
        max={12}
        step={0.25}
        onChange={(v) => patch({ strokeWidth: v })}
      />
      <Field label="Style">
        <label className="fs-lay-check">
          <input
            type="checkbox"
            checked={item.dashed === true}
            onChange={(e) => patch({ dashed: e.target.checked })}
          />{' '}
          Dashed
        </label>
        <input
          type="color"
          value={item.color}
          aria-label="Line colour"
          onChange={(e) => patch({ color: e.target.value })}
        />
      </Field>
    </>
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
      <Field label="Sample">
        <SampleSelect value={item.sample} onChange={(v) => patch({ sample: v })} />
      </Field>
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
      {item.y_dim === null && (
        <HistNormField value={item.histNorm} onChange={(v) => patch({ histNorm: v })} />
      )}
      {item.y_dim !== null && item.plotKind === 'contour' && (
        <ContourFields
          value={resolveContour(layout.style, item)}
          onChange={(c) => patch({ ...c })}
        />
      )}
      {item.y_dim !== null && (item.plotKind === 'dot' || item.plotKind === 'density') && (
        <>
          <Num
            label="Point size"
            value={item.dotSize ?? layout.style.dotSize}
            min={0.2}
            max={20}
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
        <span className="fs-hint">
          Tokens: {'{sample}'} {'{population}'} {'{group}'} {'{layout}'} {'{date}'}
        </span>
        <label className="fs-lay-check">
          <input
            type="checkbox"
            checked={item.title === ''}
            onChange={(e) => patch({ title: e.target.checked ? '' : null })}
          />{' '}
          No title
        </label>
      </Field>
      <AxisTextEditor layout={layout} items={[item]} />
      <LimitsEditor layout={layout} items={[item]} />
      <PlotDisplayEditor layout={layout} items={[item]} />
    </>
  )
}

function SampleSelect({
  value,
  onChange,
  mixed = false,
}: {
  value: string | null
  onChange: (v: string | null) => void
  /** The selected items show different samples: nothing is picked until one is chosen. */
  mixed?: boolean
}) {
  const doc = useWorkspace((s) => s.doc)
  // Samples of every group: populations resolve by path in the sample's own group.
  return (
    <select
      value={mixed ? '__mixed' : (value ?? '')}
      onChange={(e) => e.target.value !== '__mixed' && onChange(e.target.value || null)}
      aria-label="Sample"
    >
      {mixed && (
        <option value="__mixed" disabled>
          Mixed
        </option>
      )}
      <option value="">Page’s sample</option>
      {doc.groupOrder.map((g) => {
        const ids = doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === g)
        return ids.length === 0 ? null : (
          <optgroup key={g} label={doc.groups[g]?.name ?? g}>
            {ids.map((id) => (
              <option key={id} value={id}>
                {doc.samples[id]?.name ?? id}
              </option>
            ))}
          </optgroup>
        )
      })}
    </select>
  )
}

/** Histogram y scale: % of max (default), counts, or % of total. */
function HistNormField({
  value,
  onChange,
}: {
  value: HistNorm | null | undefined
  onChange: (v: HistNorm) => void
}) {
  return (
    <Field label="Y scale">
      <select
        value={value ?? 'max'}
        onChange={(e) => onChange(e.target.value as HistNorm)}
        aria-label="Histogram y scale"
        title="Histogram height: % of the tallest bin, event counts, or % of all events"
      >
        <option value="max">% of max</option>
        <option value="count">Count</option>
        <option value="total">% of total</option>
      </select>
    </Field>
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
  // the axis is read on the first series' sample: offer its channels
  const doc = useWorkspace((st) => st.doc)
  const firstParams = doc.samples[item.series[0]?.sample ?? sampleId]?.params ?? params
  return (
    <>
      <DimEditor
        label="Parameter"
        dim={item.x_dim}
        params={firstParams}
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
      <HistNormField value={item.histNorm} onChange={(v) => patch({ histNorm: v })} />
      <AxisTextEditor layout={layout} items={[item]} />
      <LimitsEditor layout={layout} items={[item]} />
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
            {SERIES_COLORS.map((c) => (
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
        disabled={item.series.length >= MAX_SERIES}
        title={item.series.length >= MAX_SERIES ? `At most ${MAX_SERIES} series` : undefined}
        onClick={() =>
          patch({
            series: [
              ...item.series,
              {
                sample: null,
                population: null,
                color: SERIES_COLORS[item.series.length % SERIES_COLORS.length] as string,
                label: null,
              },
            ],
          })
        }
      >
        Add series
      </button>
      <button
        type="button"
        className="fs-lay-btn"
        data-testid="overlay-per-sample"
        title="One series per sample of the layout's groups, all showing the first series' population (found by path in each sample's group)"
        onClick={() => {
          const d = useWorkspace.getState().doc
          const pop = item.series[0]?.population ?? null
          const path = item.series[0]?.path
          const ids = scopeSamples(d, layout.groupId, layout.scope).slice(0, MAX_SERIES)
          patch({
            series: ids.map((sid, i) => ({
              sample: sid,
              population: pop,
              ...(path ? { path } : {}),
              color: SERIES_COLORS[i % SERIES_COLORS.length] as string,
              label: null,
            })),
          })
        }}
      >
        One series per sample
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
  const setPops = (populations: (string | null)[]) =>
    patch(growTable(pageDims(layout.page), item, populations))
  const need = tableHeightFor(item.populations.length, item.fontSize)
  const hidden = Math.max(
    0,
    item.populations.length - (Math.floor((item.h + 1) / tableRowHeight(item.fontSize)) - 1),
  )
  return (
    <>
      <Field label="Sample">
        <SampleSelect value={item.sample} onChange={(v) => patch({ sample: v })} />
      </Field>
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
          <span>
            <button
              type="button"
              className="fsx-btn"
              data-testid="layout-table-all"
              onClick={() => setPops([null, ...gates.map((g) => g.id)])}
            >
              All
            </button>{' '}
            <button type="button" className="fsx-btn" onClick={() => setPops([])}>
              None
            </button>
          </span>
          <label className="fs-lay-check">
            <input
              type="checkbox"
              checked={item.populations.includes(null)}
              onChange={() => setPops(toggle(item.populations, null))}
            />{' '}
            All events
          </label>
          {gates.map((g) => (
            <label key={g.id} className="fs-lay-check">
              <input
                type="checkbox"
                checked={item.populations.includes(g.id)}
                onChange={() => setPops(toggle(item.populations, g.id))}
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
      <Field label="Height">
        <button
          type="button"
          className="fsx-btn"
          data-testid="layout-table-fit"
          disabled={Math.abs(need - item.h) < 1}
          title="Set the height so that every row shows (as far as the page reaches)"
          onClick={() =>
            patch({
              h: Math.min(need, Math.max(item.h, pageDims(layout.page).height - 12 - item.y)),
            })
          }
        >
          Fit height to rows
        </button>
        {hidden > 0 && (
          <span className="fs-hint" data-testid="layout-table-hidden">
            {hidden} row{hidden === 1 ? '' : 's'} not shown: fit the height or use a smaller font
            size.
          </span>
        )}
      </Field>
      <Field label="Decimals">
        <select
          value={item.decimals ?? ''}
          aria-label="Decimals"
          title="Decimal places of values other than counts, as in Tables"
          onChange={(e) =>
            patch({ decimals: e.target.value === '' ? null : Number(e.target.value) })
          }
        >
          <option value="">Auto (4 significant digits)</option>
          {[0, 1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </Field>
    </>
  )
}

/** Chart item: which saved chart it shows, and whether its name is drawn above it. */
function ChartEditor({ layout, item }: { layout: LayoutSheet; item: LayoutChartItem }) {
  const doc = useWorkspace((s) => s.doc)
  const charts = (doc.chartOrder ?? []).flatMap((id) => (doc.charts?.[id] ? [doc.charts[id]] : []))
  const gone = !doc.charts?.[item.chartId]
  return (
    <>
      <Field label="Chart">
        <select
          value={item.chartId}
          aria-label="Chart"
          data-testid="layout-chart-pick"
          onChange={(e) => patchItem(layout, item.id, { chartId: e.target.value })}
        >
          {gone && <option value={item.chartId}>(deleted chart)</option>}
          {charts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {gone && (
          <span className="fs-hint">
            {missingChartText(doc, item.chartId)}: pick another or remove the item.
          </span>
        )}
      </Field>
      <Field label="Title">
        <label className="fs-lay-check">
          <input
            type="checkbox"
            data-testid="layout-chart-title"
            checked={item.showTitle !== false}
            onChange={(e) => patchItem(layout, item.id, { showTitle: e.target.checked })}
          />{' '}
          Show the chart's name above it
        </label>
      </Field>
      <p className="fs-hint" data-testid="layout-chart-hint">
        Drawn once per page in the item's box with the chart's own text size (
        {doc.charts?.[item.chartId]?.fontPt ?? 8} pt, set under Figure in Tables &gt; Charts); edit
        the chart itself there.
      </p>
    </>
  )
}

type AxisItem = LayoutPlotItem | LayoutOverlayItem
type Lim = [number | null, number | null]
const AXIS_KEYS = [
  ['showTitle', 'Plot title'],
  ['showXLabel', 'X axis title'],
  ['showYLabel', 'Y axis title'],
  ['showXTicks', 'X tick labels'],
  ['showYTicks', 'Y tick labels'],
] as const
type AxisKey = (typeof AXIS_KEYS)[number][0]

/** The same value for every item, or `mixed`. */
function common<T>(vals: T[]): T | 'mixed' {
  const [first, ...rest] = vals
  return rest.every((v) => JSON.stringify(v) === JSON.stringify(first)) ? (first as T) : 'mixed'
}

/** Checkbox that shows a mixed state (several items disagree) as indeterminate. */
function Check({
  label,
  value,
  onChange,
  title,
  testId,
}: {
  label: string
  value: boolean | 'mixed'
  onChange: (v: boolean) => void
  title?: string
  testId?: string
}) {
  return (
    <label className="fs-lay-check" title={title}>
      <input
        type="checkbox"
        data-testid={testId}
        checked={value === true}
        ref={(el) => {
          if (el) el.indeterminate = value === 'mixed'
        }}
        onChange={(e) => onChange(e.target.checked)}
      />{' '}
      {label}
    </label>
  )
}

/** Axis titles and tick labels shown on these plots (unset follows the page style). */
function AxisTextEditor({ layout, items }: { layout: LayoutSheet; items: AxisItem[] }) {
  const ids = items.map((i) => i.id)
  const value = (k: AxisKey) =>
    common(items.map((i) => i[k] ?? layout.style[k] ?? true)) as boolean | 'mixed'
  return (
    <Field label="Title and axis text">
      <div className="fs-lay-checks">
        {AXIS_KEYS.map(([k, label]) => (
          <Check
            key={k}
            label={label}
            testId={`layout-${k}`}
            value={value(k)}
            title={`Show the ${label.toLowerCase()} on ${items.length > 1 ? 'these plots' : 'this plot'}`}
            onChange={(v) => patchItems(layout, ids, { [k]: v })}
          />
        ))}
      </div>
    </Field>
  )
}

/**
 * Typed axis limit: commits on Enter or blur; empty means automatic. A value that cannot be used
 * (unreadable, or refused by `check`) stays in the field, marked invalid, and is not applied.
 */
function LimitInput({
  label,
  value,
  onCommit,
  check,
  onError,
  testId,
}: {
  label: string
  value: number | null | 'mixed'
  onCommit: (v: number | null) => void
  check: (v: number | null) => string | null
  onError: (msg: string | null) => void
  testId?: string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = value === 'mixed' ? '' : formatLimit(value)
  const parsed = draft === null ? null : parseLimit(draft)
  const error =
    draft === null
      ? null
      : parsed === undefined
        ? 'Not a number: use 500K, 1.2M, 1e5 or -2000'
        : check(parsed)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reports changes of the message only
  useEffect(() => onError(error), [error])
  useEffect(() => () => onError(null), [onError])
  const commit = () => {
    if (draft === null || error !== null || parsed === undefined) return
    onCommit(parsed)
    setDraft(null)
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={label}
      data-testid={testId}
      placeholder={value === 'mixed' ? 'Mixed' : 'Auto'}
      title="Data value, e.g. 500K, 1.2M, 1e5 or -2000; empty for automatic"
      value={draft ?? shown}
      aria-invalid={error !== null}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') setDraft(null)
      }}
    />
  )
}

/** Min and max of the X (and Y) axes in data units, for one plot or several. */
function LimitsEditor({ layout, items }: { layout: LayoutSheet; items: AxisItem[] }) {
  const { sample } = useActive()
  const [errors, setErrors] = useState<Record<string, string>>({})
  // One stable callback per field, so a field's cleanup clears only its own message.
  const [reporters] = useState(() => new Map<string, (msg: string | null) => void>())
  const reporter = (k: string) => {
    let f = reporters.get(k)
    if (!f) {
      f = (msg) =>
        setErrors((e) => {
          if ((e[k] ?? null) === msg) return e
          const { [k]: _, ...rest } = e
          return msg === null ? rest : { ...rest, [k]: msg }
        })
      reporters.set(k, f)
    }
    return f
  }
  const ids = items.map((i) => i.id)
  const plots = items.filter((i): i is LayoutPlotItem => i.kind === 'plot' && i.y_dim !== null)
  const axes: { key: 'xLim' | 'yLim'; label: string; of: AxisItem[] }[] = [
    { key: 'xLim', label: 'X', of: items },
    ...(plots.length === items.length ? [{ key: 'yLim' as const, label: 'Y', of: plots }] : []),
  ]
  const limOf = (i: AxisItem, key: 'xLim' | 'yLim'): Lim =>
    (key === 'xLim' ? i.xLim : (i as LayoutPlotItem).yLim) ?? [null, null]
  const end = (of: AxisItem[], key: 'xLim' | 'yLim', k: 0 | 1) =>
    common(of.map((i) => limOf(i, key)[k]))
  const set = (key: 'xLim' | 'yLim', k: 0 | 1, v: number | null) =>
    patchItems(layout, ids, (it) => {
      const cur: Lim = [...((it as LayoutPlotItem)[key] ?? [null, null])] as Lim
      cur[k] = v
      return { [key]: cur[0] === null && cur[1] === null ? null : cur }
    })
  // Checked against every selected plot: its scale, parameter range and other limit.
  const check = (of: AxisItem[], key: 'xLim' | 'yLim', k: 0 | 1) => (v: number | null) => {
    for (const i of of) {
      const dim = key === 'xLim' ? i.x_dim : (i as LayoutPlotItem).y_dim
      if (!dim) continue
      const range = sample?.params.find((p) => p.name === dim.param)?.range ?? 262144
      const msg = limitError(v, k, limOf(i, key)[k === 0 ? 1 : 0], {
        scale: dim.transform.type,
        range,
      })
      if (msg) return msg
    }
    return null
  }
  const shown = Object.entries(errors)
  return (
    <Field label="Axis limits">
      <div className="fs-lay-limits">
        <span />
        <span className="fs-lay-muted">Min</span>
        <span className="fs-lay-muted">Max</span>
        {axes.map(({ key, label, of }) => (
          <Fragment key={key}>
            <span>{label}</span>
            {([0, 1] as const).map((k) => (
              <LimitInput
                key={k}
                label={`${label} ${k === 0 ? 'minimum' : 'maximum'}`}
                testId={`layout-${key}-${k === 0 ? 'min' : 'max'}`}
                value={end(of, key, k)}
                check={check(of, key, k)}
                onError={reporter(`${label} ${k === 0 ? 'min' : 'max'}`)}
                onCommit={(v) => set(key, k, v)}
              />
            ))}
          </Fragment>
        ))}
      </div>
      {shown.length > 0 ? (
        shown.map(([k, msg]) => (
          <small key={k} className="fs-lay-err" role="alert" data-testid="layout-limit-error">
            {k}: {msg}
          </small>
        ))
      ) : (
        <span className="fs-hint">In data units (500K, 1e5); empty fits automatically.</span>
      )}
    </Field>
  )
}

/** Colour map and gate display of plots: overrides of the page style. */
function PlotDisplayEditor({ layout, items }: { layout: LayoutSheet; items: LayoutPlotItem[] }) {
  const ids = items.map((i) => i.id)
  const s = layout.style
  const cmap = common(items.map((i) => (i.colorMap ? normalizeColorMap(i.colorMap) : null)))
  return (
    <>
      <Field label="Colour map">
        <select
          value={cmap === 'mixed' ? '__mixed' : (cmap ?? '')}
          aria-label="Plot colour map"
          onChange={(e) =>
            e.target.value !== '__mixed' &&
            patchItems(layout, ids, { colorMap: e.target.value || null })
          }
        >
          {cmap === 'mixed' && <option value="__mixed">Mixed</option>}
          <option value="">Page default ({colorMapLabel(s.colorMap)})</option>
          {COLOR_MAPS.map((c) => (
            <option key={c} value={c}>
              {COLOR_MAP_LABELS[c]}
            </option>
          ))}
        </select>
      </Field>
      <Check
        label="Show gates"
        value={common(items.map((i) => i.showGates ?? s.showGates))}
        onChange={(v) => patchItems(layout, ids, { showGates: v })}
      />
      <Check
        label="Show gate labels"
        value={common(items.map((i) => i.showGateLabels ?? s.showGateLabels))}
        onChange={(v) => patchItems(layout, ids, { showGateLabels: v })}
      />
    </>
  )
}

/** Properties shared by several selected items: group size and position, and plot settings. */
function MultiEditor({ layout, items }: { layout: LayoutSheet; items: LayoutItem[] }) {
  const ids = items.map((i) => i.id)
  const bb = bounds(items)
  const set = (k: 'x' | 'y' | 'w' | 'h') => (v: number) =>
    setGroupBox(layout, ids, { [k]: v }, `layout-group-${ids.join(',')}-${k}`)
  const axisItems = items.filter((i): i is AxisItem => i.kind === 'plot' || i.kind === 'overlay')
  const plots = items.filter((i): i is LayoutPlotItem => i.kind === 'plot')
  const twoD = plots.filter((p) => p.y_dim !== null)
  const kind = common(twoD.map((p) => p.plotKind))
  const dot = common(twoD.map((p) => p.dotSize ?? layout.style.dotSize))
  // plots, tables, labels and one-sample overlays each show one sample: change them all at once
  const sampled = items.filter((i) => oneSampleOf(i) !== undefined)
  const sample = common(sampled.map((i) => oneSampleOf(i) ?? null))
  const comparing = items.filter((i) => i.kind === 'overlay' && oneSampleOf(i) === undefined)
  return (
    <>
      <header className="fs-lay-ih">
        <strong>{items.length} items selected</strong>
        <button type="button" className="fs-lay-btn" onClick={() => removeItems(layout, ids)}>
          Delete
        </button>
      </header>
      <div className="fs-lay-numgrid" data-testid="layout-group-geometry">
        <Num label="X" value={bb.x} onChange={set('x')} />
        <Num label="Y" value={bb.y} onChange={set('y')} />
        <Num
          label="W"
          value={bb.w}
          onChange={set('w')}
          min={20}
          title="Scales the whole selection"
        />
        <Num
          label="H"
          value={bb.h}
          onChange={set('h')}
          min={20}
          title="Scales the whole selection"
        />
      </div>
      <Rotation layout={layout} items={items} />
      {sampled.length > 0 && (
        <Field label={`Sample (${sampled.length} item${sampled.length === 1 ? '' : 's'})`}>
          <SampleSelect
            value={sample === 'mixed' ? null : sample}
            mixed={sample === 'mixed'}
            onChange={(v) =>
              patchItems(
                layout,
                sampled.map((i) => i.id),
                (it) => sampleSwitch(it, v),
              )
            }
          />
          {comparing.length > 0 && (
            <span className="fs-hint" data-testid="layout-multi-sample-hint">
              {comparing.length === 1
                ? 'The overlay comparing samples keeps its own.'
                : `The ${comparing.length} overlays comparing samples keep their own.`}
            </span>
          )}
        </Field>
      )}
      {twoD.length > 0 && (
        <Field label="Plot type">
          <select
            value={kind === 'mixed' ? '__mixed' : kind}
            aria-label="Plot type"
            onChange={(e) =>
              e.target.value !== '__mixed' &&
              patchItems(
                layout,
                twoD.map((p) => p.id),
                { plotKind: e.target.value },
              )
            }
          >
            {kind === 'mixed' && <option value="__mixed">Mixed</option>}
            {KINDS.filter((k) => k !== 'histogram').map((k) => (
              <option key={k} value={k}>
                {k[0]?.toUpperCase()}
                {k.slice(1)}
              </option>
            ))}
          </select>
        </Field>
      )}
      {twoD.length > 0 && kind === 'contour' && (
        <ContourFields
          value={resolveContour(layout.style, twoD[0])}
          onChange={(c) =>
            patchItems(
              layout,
              twoD.map((p) => p.id),
              { ...c },
            )
          }
        />
      )}
      {twoD.length > 0 && (
        <Num
          label="Point size"
          value={dot === 'mixed' ? layout.style.dotSize : dot}
          min={0.2}
          max={20}
          step={0.1}
          onChange={(v) =>
            patchItems(
              layout,
              twoD.map((p) => p.id),
              { dotSize: Math.max(0.2, v) },
            )
          }
        />
      )}
      {axisItems.length > 0 && <AxisTextEditor layout={layout} items={axisItems} />}
      {axisItems.length > 0 && <LimitsEditor layout={layout} items={axisItems} />}
      {plots.length > 0 && <PlotDisplayEditor layout={layout} items={plots} />}
      {axisItems.length < items.length && (
        <p className="fs-hint">
          Plot settings apply to the {axisItems.length} selected plots; use the toolbar to align,
          distribute or reorder.
        </p>
      )}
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
      {item.kind === 'chart' && <ChartEditor layout={layout} item={item} />}
      {item.kind === 'line' && <LineEditor layout={layout} item={item} />}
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
              Tokens: {TEXT_TOKENS.join(' ')} ({'{population}'}: the nearest plot&rsquo;s)
            </span>
            {unknownTokens(item.text).length > 0 && (
              <span className="fs-hint fs-lay-error" data-testid="layout-text-unknown">
                Not a token, printed as typed: {unknownTokens(item.text).join(' ')}
              </span>
            )}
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
          <Field label="Sample">
            <SampleSelect value={item.sample} onChange={(v) => patch({ sample: v })} />
          </Field>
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
        </>
      )}
    </>
  )
}

/**
 * Author written into exported PDFs: saved with the project. The name last typed in this browser
 * is the default for projects that have none yet.
 */
function AuthorField() {
  const [local, setLocal] = useAtom(pdfAuthorAtom)
  const saved = useWorkspace((s) => s.doc.pdfAuthor)
  const dispatch = useWorkspace((s) => s.dispatch)
  return (
    <input
      type="text"
      value={saved ?? local}
      placeholder="Name written into PDF exports (operator in per-sample headers)"
      aria-label="PDF author"
      onChange={(e) => {
        dispatch({ type: 'setPdfAuthor', author: e.target.value }, 'pdf-author')
        setLocal(e.target.value)
        store(PDF_AUTHOR_KEY, e.target.value)
      }}
    />
  )
}

/**
 * The groups whose samples the layout iterates over (pages per sample, all-samples exports). Plots
 * name populations of the home group; other groups draw the population with the same path.
 */
function ScopeField({ layout }: { layout: LayoutSheet }) {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const inScope = scopeGroups(doc, layout.groupId, layout.scope)
  const set = (scope: string[] | 'all') =>
    dispatch({ type: 'updateLayout', id: layout.id, patch: { scope } })
  return (
    <Field label="Samples from">
      <fieldset className="fs-lay-scope" aria-label="Layout groups">
        <label className="fs-lay-check">
          <input
            type="checkbox"
            checked={layout.scope === 'all'}
            onChange={(e) => set(e.target.checked ? 'all' : [layout.groupId])}
          />{' '}
          All groups
          {doc.groupOrder.some((g) => doc.groups[g]?.controls) && (
            <span className="fsx-faint"> except compensation controls</span>
          )}
        </label>
        {doc.groupOrder.map((g) => (
          <label key={g} className="fs-lay-check">
            <input
              type="checkbox"
              checked={inScope.includes(g)}
              disabled={g === layout.groupId || layout.scope === 'all'}
              onChange={(e) =>
                set(e.target.checked ? [...inScope, g] : inScope.filter((x) => x !== g))
              }
            />{' '}
            {doc.groups[g]?.name ?? g}
            {g === layout.groupId && (
              <span
                className="fsx-faint"
                title="The plots of this layout name populations of this group; other groups draw the population with the same path."
              >
                {' '}
                · plots' group
              </span>
            )}
          </label>
        ))}
      </fieldset>
    </Field>
  )
}

/**
 * Shorter sample names on the pages: drop the prefix every sample of the layout shares, and/or
 * remove typed text wherever it appears. The preview shows the first sample before and after.
 */
function SampleNameFields({
  layout,
  setStyle,
}: {
  layout: LayoutSheet
  setStyle: (p: Partial<LayoutSheet['style']>) => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const s = layout.style
  const ids = scopeSamples(doc, layout.groupId, layout.scope)
  const trim = layoutNameTrim(doc, layout)
  const shown = ids.slice(0, 3).flatMap((id) => {
    const name = doc.samples[id]?.name
    return name === undefined ? [] : [{ id, name, short: trimSampleName(name, trim) }]
  })
  const changed = shown.some((x) => x.short !== x.name)
  const hintId = useId()
  return (
    <Field label="Sample names on the pages">
      <div className="fs-lay-names" data-testid="layout-sample-names">
        <Check
          label="Drop the prefix all samples share"
          value={s.trimSamplePrefix ?? false}
          testId="layout-trim-prefix"
          title="Plot titles, {sample} and overlay legends leave out the start every sample of this layout has in common (cut at _ - . or a space). File names stay whole."
          onChange={(v) => setStyle({ trimSamplePrefix: v })}
        />
        {s.trimSamplePrefix && (
          <span
            className="fs-hint"
            id={`${hintId}-prefix`}
            aria-live="polite"
            data-testid={trim.prefix ? 'layout-trim-prefix-found' : undefined}
          >
            {trim.prefix
              ? `Removing “${trim.prefix}”`
              : ids.length < 2
                ? 'Needs two or more samples in the layout.'
                : 'The samples share no prefix ending in _ - . or a space.'}
          </span>
        )}
        <label className="fs-lay-names-label" htmlFor={`${hintId}-remove`}>
          Text to remove from every name
        </label>
        <input
          id={`${hintId}-remove`}
          type="text"
          value={s.sampleNameRemove ?? ''}
          placeholder="e.g. 20251218_ExperimentX_"
          aria-describedby={`${hintId}-remove-hint`}
          data-testid="layout-name-remove"
          onChange={(e) => setStyle({ sampleNameRemove: e.target.value })}
        />
        <span className="fs-hint" id={`${hintId}-remove-hint`}>
          Removed wherever it appears (case-sensitive). File names stay whole.
        </span>
        {changed && (
          <ul className="fs-lay-names-preview" aria-label="Shortened sample names">
            {shown.map((x) => (
              <li key={x.id} title={x.name}>
                {x.short}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Field>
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
      <ScopeField layout={layout} />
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
          value={normalizeColorMap(s.colorMap)}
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
      <ContourFields value={resolveContour(s)} onChange={(c) => setStyle(c)} />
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
          min={0}
          max={48}
          integer
          title="Gate label font size in whole points (0 to 48); 0 hides the labels"
          onChange={(v) => setStyle({ gateLabelFont: v })}
        />
        <Num
          label="Point size"
          value={s.dotSize}
          min={0.2}
          max={20}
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
      <label
        className="fs-lay-check"
        title="Add † to gates (and table populations) tailored for the drawn sample, with a footnote on the page"
      >
        <input
          type="checkbox"
          data-testid="layout-mark-tailored"
          checked={s.markTailored ?? true}
          onChange={(e) => setStyle({ markTailored: e.target.checked })}
        />{' '}
        Mark tailored gates (†)
      </label>
      <SampleNameFields layout={layout} setStyle={setStyle} />
      <Field label="Title and axis text (page default)">
        <div className="fs-lay-checks">
          {AXIS_KEYS.map(([k, label]) => (
            <Check
              key={k}
              label={label}
              value={s[k] ?? true}
              onChange={(v) => setStyle({ [k]: v })}
            />
          ))}
        </div>
      </Field>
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
        {/* Keyed by item: a draft typed for one item never carries over to the next. */}
        <ItemEditor
          key={items[0].id}
          layout={layout}
          item={items[0]}
          sampleId={iter}
          params={sample.params}
        />
      </div>
    )
  }
  if (items.length > 1) {
    return (
      <div className="fs-lay-insp" data-testid="layout-multi-inspector">
        <MultiEditor key={selection.join(',')} layout={layout} items={items} />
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
