import type { AnalysisKind } from '@flowstate/engine'
import { gateColor, quadSplit } from '@flowstate/plot-engine'
import {
  type Dim,
  type Shape,
  STAT_NAMES,
  type StatName,
  type TransformSpec,
} from '@flowstate/schemas'
import {
  type ChartDoc,
  type CompDoc,
  descendants,
  exportBundle,
  freeSiblingName,
  type GateDoc,
  type GroupDoc,
  gatesForSample,
  type LayoutPlotItem,
  type LayoutSheet,
  layoutSheet,
  layoutSheets,
  mappedParam,
  newId,
  newLayout,
  pageDims,
  populationPath,
  type SampleDoc,
  scopeSamples,
  type TableColumn,
  type TableDoc,
  toEngineGates,
  treeOrder,
  useWorkspace,
} from '@flowstate/state'
import { getDefaultStore } from 'jotai'
import { askConfirm } from '../design-system/confirm'
import {
  domRaster,
  exportPdf,
  exportPng,
  exportSvg,
  type PageProblem,
  problemText,
  type RenderEnv,
  withPngDpi,
} from '../export'
import { figureOf, renderChartSvg } from '../export/charts'
import { embedSvgFonts } from '../export/fonts'
import { tableSheet, xlsxWorkbook } from '../export/xlsx'
import { openProject, saveProject } from '../project/commands'
import { inTauri } from '../project/download'
import {
  baseName,
  hasLocation,
  isDirty,
  markSaved,
  projectName,
  useProjectFile,
} from '../project/fileState'
import { cancelStep, ensureLoaded, runAnalysis, useRuntime, useSteps } from '../runtime'
import { runMemoryProblem } from '../runtime/runMemory'
import { loadedEventBytes } from '../runtime/runtime'
import {
  selectedGateAtom,
  selectedPopAtom,
  selectedSampleAtom,
  type View,
  viewAtom,
} from '../shell/atoms'
import { settings } from '../shell/settings'
import { commandLabel, redoWithFeedback, undoWithFeedback } from '../shell/undo'
import {
  analysisTransform,
  buildSpec,
  clusterSummary,
  DEFAULT_SEED,
  defaultOptions,
  type FormState,
  kindMeta,
  type OptionValues,
  perSampleCap,
  stepKind,
  uniqueName,
  validateForm,
} from '../views/analysis/lib'
import { defaultChart, plottable, statsReport, statsTsv } from '../views/charts/data'
import { loadChartData, loadTableRows } from '../views/charts/layoutData'
import { acquisitionVariants, findAcquisitionDoc } from '../views/compensation/groups'
import { canApply } from '../views/compensation/spillover'
import { defaultSpecFor } from '../views/compensation/transforms'
import { markerName, quadNames } from '../views/gating/lib'
import { addStrategyPage } from '../views/layout/actions'
import { overlayItemForSamples, plotItemFor } from '../views/layout/items'
import { DEFAULT_STRATEGY, excludeOutside } from '../views/layout/strategy'
import { columnTitle, paramLabelsOf, serializeTable, VALUE_STATS } from '../views/tables/compute'
import { ensureGroup, runImport } from '../views/workspace/importFlow'
import { compLabel, groupLabel } from '../views/workspace/samples'
import { importReportAtom } from '../views/workspace/state'
import {
  crossing,
  fromShape,
  type Geometry,
  peaksAndDips,
  type ShapeName,
  shapeName,
  short,
  toShape,
} from './geometry'
import type { Content, ToolContext } from './link'
import {
  allCharts,
  allGroups,
  allLayouts,
  allSamples,
  allTables,
  dimOf,
  findChart,
  findGate,
  findGroup,
  findLayout,
  findParam,
  findPopulation,
  findSample,
  findTable,
  pickSamples,
  samplesOf,
} from './lookup'

/**
 * What Claude Code can do in this window. The tools are described in `crates/mcp/tools.json`; each
 * has its handler here. They act through the same commands as the user's own clicks, so every
 * change shows at once and is one step to undo, labelled "Claude: …".
 */
type Args = Record<string, unknown>
type Handler = (a: Args, ctx: ToolContext) => Promise<Content[] | string | object>

const store = getDefaultStore()
const doc = () => useWorkspace.getState().doc
const LABEL = 'Claude: '

function dispatch(
  cmd: Parameters<ReturnType<typeof useWorkspace.getState>['dispatch']>[0],
  label?: string,
  key?: string,
): void {
  useWorkspace
    .getState()
    .dispatch(cmd, key ?? `claude:${newId()}`, { label: LABEL + (label ?? commandLabel(cmd)) })
}

/** Mark history entries made since `before` that match, where the code making them has no label to give. */
function claim(before: ReadonlySet<unknown>, match: (e: { coalesce?: string }) => boolean): void {
  useWorkspace.setState((s) => ({
    history: {
      ...s.history,
      past: s.history.past.map((e) =>
        before.has(e) || e.label?.startsWith(LABEL) || !match(e as { coalesce?: string })
          ? e
          : { ...e, label: LABEL + (e.label ?? commandLabel(e.command)) },
      ),
    },
  }))
}
const past = () => new Set<unknown>(useWorkspace.getState().history.past)

function engine() {
  const e = useRuntime.getState().engine
  if (!e) throw new Error('FlowState is still starting; try again in a few seconds')
  return e
}

/** The engine's id of a sample, loading its events first when they are not in memory. */
async function loaded(s: SampleDoc): Promise<string> {
  await ensureLoaded(s.id)
  const r = useRuntime.getState()
  const id = r.engineIds[s.id]
  if (!id) throw new Error(r.errors[s.id] ?? `${s.name} could not be loaded`)
  return id
}

/** Scale names as the tools take them. */
const scaleName = (t: TransformSpec): string =>
  t.type === 'asinh' ? 'arcsinh' : t.type === 'biex' ? 'biexponential' : t.type

/** `base` when it is free, else with a number. */
const freeName = (base: string, taken: Set<string>): string =>
  taken.has(base) ? uniqueName(base, taken) : base

const text = (t: string): Content => ({ type: 'text', text: t })
const tsv = (rows: (string | number | null | undefined)[][]): string =>
  rows.map((r) => r.map((v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')
const num = (v: number | null | undefined): number | null =>
  v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toPrecision(5))

async function image(blob: Blob): Promise<Content> {
  const b = new Uint8Array(await blob.arrayBuffer())
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return { type: 'image', data: btoa(s), mimeType: 'image/png' }
}

function env(): RenderEnv {
  const r = useRuntime.getState()
  return {
    engine: engine(),
    doc: doc(),
    engineIdOf: (id) => useRuntime.getState().engineIds[id],
    compVersionOf: (id) => r.compVersion[id] ?? 0,
    scale: 2,
    raster: domRaster,
  }
}

const popText = (g: GroupDoc, id: string | null) =>
  id === null ? '/' : populationPath(g.gates, id)
const paramText = (s: SampleDoc | undefined, name: string) => {
  const p = s && (mappedParam(s, name, true) ?? s.params.find((q) => q.name === name))
  const m = p?.stain?.trim()
  return m && m !== name ? `${name} (${m})` : name
}

/* ------------------------------------------------------------------ reading */

const getProject: Handler = async () => {
  const d = doc()
  const f = useProjectFile.getState()
  const { status } = useSteps.getState()
  return {
    name: projectName(f.file, d),
    file: f.file?.path ?? f.file?.name ?? null,
    unsaved_changes: isDirty(d, f),
    access: settings().claude === 'edit' ? 'read and edit' : 'read only',
    groups: allGroups(d).map((g) => ({
      name: groupLabel(g.name),
      ...(g.controls ? { compensation_controls: true } : {}),
      samples: samplesOf(d, g.id).map((s) => ({
        name: s.name,
        id: s.id,
        events: s.nEvents,
        ...(Object.keys(s.tags).length ? { tags: s.tags } : {}),
      })),
      populations: treeOrder(g.gates, g.gateOrder).map((id) => popText(g, id)),
    })),
    compensation_matrices: d.compensationOrder.flatMap((id) => {
      const c = d.compensations[id]
      return c
        ? [
            {
              name: compLabel(c),
              id,
              samples: allSamples(d).filter((s) => s.compensationId === id).length,
            },
          ]
        : []
    }),
    tables: allTables(d).map((t) => ({
      name: t.name,
      id: t.id,
      columns: t.columns.map((c) => columnTitle(c, d.groups[t.groupId]?.gates ?? {})),
    })),
    charts: allCharts(d).map((c) => ({ name: c.name, id: c.id, table: d.tables[c.tableId]?.name })),
    layouts: allLayouts(d).map((l) => ({ name: l.name, id: l.id, pages: l.pages.length })),
    analysis_runs: d.stepOrder.flatMap((id) => {
      const s = d.steps[id]
      return s
        ? [
            {
              name: s.name,
              method: stepKind(s) ?? s.kind,
              status: status[id] ?? 'pending',
              parameters: s.columns,
            },
          ]
        : []
    }),
  }
}

const getSample: Handler = async (a) => {
  const d = doc()
  const s = findSample(d, a.sample as string)
  const want = (a.keywords as string[] | undefined) ?? []
  const keys = want.includes('*') ? Object.keys(s.keywords) : want
  const comp = s.compensationId ? d.compensations[s.compensationId] : undefined
  const scale = (name: string) => {
    const t = dimOf(d, s, findParam(s, name)).transform
    const { type: _, ...rest } = t
    return { type: scaleName(t), ...rest }
  }
  return {
    name: s.name,
    id: s.id,
    group: groupLabel(d.groups[s.groupId]?.name ?? ''),
    events: s.nEvents,
    ...(s.every ? { subsample: `every ${s.every}th event of the file` } : {}),
    compensation: comp ? compLabel(comp) : 'none',
    spillover_matrix_in_file: s.spillover !== null,
    tags: s.tags,
    parameters: s.params.map((p) => ({
      channel: p.name,
      ...(p.stain?.trim() && p.stain !== p.name ? { marker: p.stain.trim() } : {}),
      kind: p.kind,
      scale: scale(p.name),
      p1: num(p.p01),
      p99: num(p.p99),
    })),
    ...(keys.length
      ? { keywords: Object.fromEntries(keys.map((k) => [k, s.keywords[k] ?? null])) }
      : { keyword_count: Object.keys(s.keywords).length }),
  }
}

/** Counts of every population of a sample. */
async function countsOf(s: SampleDoc) {
  return engine().evaluate(await loaded(s), toEngineGates(gatesForSample(doc(), s.id)))
}

const share = (n: number | undefined, of: number | undefined): number | null =>
  n === undefined || !of ? null : num((n / of) * 100)

const getStatistics: Handler = async (a, ctx) => {
  const list = pickSamples(doc(), a.samples as string[] | undefined, a.group as string | undefined)
  const stats = (a.statistics as string[] | undefined) ?? [
    'count',
    'percent_parent',
    'percent_total',
    ...(a.parameters ? ['median'] : []),
  ]
  const values = stats.filter((s): s is StatName => (VALUE_STATS as string[]).includes(s))
  const refs = (a.parameters as string[] | undefined) ?? []
  if (values.length && !refs.length)
    throw new Error(`${values.join(', ')}: set \`parameters\` to the channels or markers to use`)
  const plain = stats.filter((s) => !values.includes(s as StatName))
  const head = [
    'sample',
    'population',
    ...plain,
    ...refs.flatMap((r) => values.map((v) => `${v} ${r}`)),
  ]
  const rows: (string | number | null)[][] = [head]
  const notes: string[] = []
  for (const [i, s] of list.entries()) {
    ctx.signal.throwIfAborted()
    ctx.progress(i / list.length, s.name)
    const d = doc()
    const g = findGroup(d, undefined, s)
    const wanted = a.populations as string[] | undefined
    const pops: (string | null)[] = []
    for (const p of wanted ?? ['/', ...treeOrder(g.gates, g.gateOrder)]) {
      try {
        pops.push(findPopulation(g, p))
      } catch (e) {
        // samples of another group may lack it: say so and go on
        if (list.length === 1) throw e
        notes.push(`${s.name}: ${(e as Error).message.split('. There are')[0]}`)
      }
    }
    const { total, counts } = await countsOf(s)
    const count = (id: string | null | undefined) => (id ? counts[id] : total)
    const params = values.length ? refs.map((r) => findParam(s, r)) : []
    const r =
      params.length && pops.length
        ? await engine().stats({
            sample: await loaded(s),
            gates: toEngineGates(gatesForSample(d, s.id)),
            populations: pops,
            params: params.map((p) => ({ ...dimOf(d, s, p), param: p.name })),
            stats: values,
            space: 'raw',
          })
        : null
    for (const p of pops)
      rows.push([
        s.name,
        popText(g, p),
        ...plain.map((st) =>
          st === 'count'
            ? (count(p) ?? null)
            : st === 'percent_total'
              ? share(count(p), total)
              : p === null
                ? null
                : share(count(p), count(g.gates[p]?.parent)),
        ),
        ...params.flatMap((q) =>
          values.map((v) => num(r?.results[p ?? '__all__']?.params[q.name]?.[v])),
        ),
      ])
  }
  return tsv(rows) + (notes.length ? `\n\n${[...new Set(notes)].join('\n')}` : '')
}

const getGates: Handler = async (a) => {
  const d = doc()
  const s = a.sample ? findSample(d, a.sample as string) : undefined
  const g = findGroup(d, s ? undefined : (a.group as string | undefined), s)
  const top = findPopulation(g, a.population as string | undefined)
  const keep = top === null ? null : new Set([top, ...descendants(g.gates, top)])
  const ref = s ?? samplesOf(d, g.id)[0]
  const all = s ? gatesForSample(d, s.id) : treeOrder(g.gates, g.gateOrder).map((id) => g.gates[id])
  const c = s ? await countsOf(s) : null
  const out = []
  for (const x of all) {
    if (!x || (keep && !keep.has(x.id))) continue
    const n = c?.counts[x.id]
    out.push({
      population: popText(g, x.id),
      id: x.id,
      shape: shapeName(x.shape),
      ...(x.dims[0] ? { x: paramText(ref, x.dims[0].param) } : {}),
      ...(x.dims[1] ? { y: paramText(ref, x.dims[1].param) } : {}),
      ...(x.shape.kind === 'boolean'
        ? {
            operator: x.shape.op,
            operands: x.shape.operands.map((o, i) =>
              x.shape.kind === 'boolean' && x.shape.negate?.[i]
                ? `not ${popText(g, o)}`
                : popText(g, o),
            ),
          }
        : { geometry: await fromShape(engine(), x.dims, x.shape) }),
      ...(x.quadId ? { part_of_quadrant: true } : {}),
      ...(s && g.tailored[s.id]?.[x.id] ? { own_geometry_for_this_sample: true } : {}),
      ...(c ? { count: n, percent_parent: share(n, x.parent ? c.counts[x.parent] : c.total) } : {}),
    })
  }
  return { group: groupLabel(g.name), ...(s ? { sample: s.name } : {}), gates: out }
}

const getHistogram: Handler = async (a) => {
  const d = doc()
  const s = findSample(d, a.sample as string)
  const g = findGroup(d, undefined, s)
  const pop = findPopulation(g, a.population as string | undefined)
  const p = findParam(s, a.parameter as string)
  const x: Dim = { ...dimOf(d, s, p), param: p.name }
  const sample = await loaded(s)
  const gates = toEngineGates(gatesForSample(d, s.id))
  const bins = (a.bins as number | undefined) ?? 64
  const spread = await engine().stats({
    sample,
    gates,
    populations: [pop],
    params: [x],
    stats: ['p0.1', 'p99.9'],
    space: 'scale',
  })
  const q = spread.results[pop ?? '__all__']
  const lo = q?.params[p.name]?.['p0.1']
  const hi = q?.params[p.name]?.['p99.9']
  if (!q?.count) return `${popText(g, pop)} holds no events in ${s.name}`
  if (typeof lo !== 'number' || typeof hi !== 'number')
    return `${paramText(s, p.name)} has no finite values in ${popText(g, pop)}`
  const pad = Math.max((hi - lo) * 0.03, 1e-6)
  const range: [number, number] = [lo - pad, hi + pad]
  const h = await engine().hist1d({ sample, x, range, bins, gates, population: pop })
  const step = (range[1] - range[0]) / bins
  const edges = (
    await engine().convert(
      x.transform,
      Array.from({ length: bins + 1 }, (_, i) => range[0] + i * step),
      true,
    )
  ).map((v) => short(v))
  const mids = (
    await engine().convert(
      x.transform,
      Array.from({ length: bins }, (_, i) => range[0] + (i + 0.5) * step),
      true,
    )
  ).map((v) => short(v))
  const { peaks, dips } = peaksAndDips(h.data)
  return [
    `${s.name}, ${popText(g, pop)}: ${paramText(s, p.name)}, ${q.count} events, ${scaleName(x.transform)} scale. The bins cover all but 0.1 % of the events at each end.`,
    `Peaks at: ${peaks.map((i) => mids[i]).join(', ') || 'none'}`,
    `Dips between peaks at: ${dips.map((i) => mids[i]).join(', ') || 'none (one peak)'}`,
    '',
    tsv([['from', 'to', 'count'], ...Array.from(h.data, (n, i) => [edges[i], edges[i + 1], n])]),
  ].join('\n')
}

/** A page made only to be looked at. */
function sheetOf(groupId: string, width: number, height: number): LayoutSheet {
  const l = newLayout(newId(), 'view', groupId)
  l.page = { size: 'custom', orientation: 'landscape', width, height }
  return layoutSheet(l)
}

/** Pixels per inch that keep a page's longer side near `px` pixels. */
const dpiFor = (w: number, h: number, px: number) => Math.min(200, (px / Math.max(w, h)) * 72)

const showPlot: Handler = async (a) => {
  const list = pickSamples(doc(), a.samples as string[])
  for (const s of list) await loaded(s)
  const d = doc()
  const first = list[0] as SampleDoc
  const g = findGroup(d, undefined, first)
  const pop = findPopulation(g, a.population as string | undefined)
  const dim = (ref: unknown): Dim | null => {
    if (!ref) return null
    const own = dimOf(d, first, findParam(first, ref as string))
    // gates show on the scale they were drawn on
    const drawn = Object.values(g.gates)
      .filter((x) => x.parent === pop)
      .flatMap((x) => x.dims)
      .find((x) => x.param === own.param)
    return drawn ?? own
  }
  const x = dim(a.x)
  const y = dim(a.y)
  if (y && !x) throw new Error('Set `x` as well as `y`')
  const lim = (r: unknown) => (r ? { min: (r as number[])[0], max: (r as number[])[1] } : null)
  const many = list.length > 1
  if (a.overlay) {
    const item = overlayItemForSamples(
      d,
      list.map((s) => s.id),
      pop,
    )
    if (!item) throw new Error('Nothing to draw')
    const sheet = sheetOf(g.id, 480, 340)
    sheet.items = [
      {
        ...item,
        x: 10,
        y: 10,
        w: 460,
        h: 320,
        legend: 'outside',
        ...(x ? { x_dim: x } : {}),
        ...(a.x_range ? { xLim: Object.values(lim(a.x_range) ?? {}) as [number, number] } : {}),
      },
    ]
    return [
      await image(await exportPng(env(), sheet, first.id, dpiFor(480, 340, 1000))),
      text(
        `Histograms of ${paramText(first, (x ?? item.x_dim).param)} in ${popText(g, pop)}, each as % of its highest bin: ${list.map((s) => s.name).join(', ')}`,
      ),
    ]
  }
  const base = plotItemFor(d, first, pop, { x: 0, y: 0 })
  const kind = a.kind as LayoutPlotItem['plotKind'] | undefined
  const flat = kind === 'histogram' || (x !== null && y === null)
  const item: LayoutPlotItem = {
    ...base,
    ...(x ? { x_dim: x, xRange: null, yRange: null } : {}),
    y_dim: flat ? null : x ? y : base.y_dim,
    ...(a.x_range ? { xLim: a.x_range as [number, number] } : {}),
    ...(a.y_range ? { yLim: a.y_range as [number, number] } : {}),
  }
  item.plotKind = item.y_dim
    ? ((kind === 'histogram' ? undefined : kind) ??
      (base.plotKind === 'histogram' ? 'density' : base.plotKind))
    : 'histogram'
  const cols = Math.ceil(Math.sqrt(list.length))
  const side = many ? 240 : 380
  const gap = 12
  const w = gap + cols * (side + gap)
  const h = gap + Math.ceil(list.length / cols) * (side + gap)
  const sheet = sheetOf(g.id, w, h)
  sheet.items = list.map((s, i) => ({
    ...item,
    id: newId(),
    sample: s.id,
    x: gap + (i % cols) * (side + gap),
    y: gap + Math.floor(i / cols) * (side + gap),
    w: side,
    h: side,
    // sample names are cut to what tells them apart only among several
    title: many ? s.name : `${s.name}: ${popText(g, pop)}`,
  }))
  const problems: PageProblem[] = []
  const png = await exportPng(
    env(),
    sheet,
    first.id,
    dpiFor(w, h, many ? 1500 : 900),
    'page',
    problems,
  )
  const lines = []
  for (const s of list) {
    const c = await countsOf(s)
    const own = findPopulation(findGroup(d, undefined, s), popText(g, pop))
    lines.push(`${s.name}: ${own ? c.counts[own] : c.total} events in ${popText(g, pop)}`)
  }
  return [
    await image(png),
    text(
      [
        `x: ${paramText(first, item.x_dim.param)}, ${scaleName(item.x_dim.transform)} scale${item.y_dim ? `; y: ${paramText(first, item.y_dim.param)}, ${scaleName(item.y_dim.transform)} scale` : '; histogram'}`,
        ...lines,
        ...problems.map(problemText),
      ].join('\n'),
    ),
  ]
}

/** The drawing of a chart, and what its tests found. */
async function chartFigure(c: ChartDoc) {
  const t = doc().tables[c.tableId]
  if (!t) throw new Error(`The table of chart ${c.name} was deleted`)
  for (const id of scopeSamples(doc(), t.groupId, t.scope)) {
    const s = doc().samples[id]
    if (s) await ensureLoaded(s.id)
  }
  const data = await loadChartData(env(), c)
  if (!data) throw new Error(`Chart ${c.name} has nothing to draw`)
  const fig = figureOf(c)
  const svg = await embedSvgFonts(renderChartSvg(c, data)).catch(() => renderChartSvg(c, data))
  const png = async (dpi: number) => {
    const sized = svg.replace(
      /width="[^"]*mm" height="[^"]*mm"/,
      `width="${fig.width}" height="${fig.height}"`,
    )
    const blob = await domRaster.svgToPng(sized, fig.width, fig.height, dpi / 72)
    return withPngDpi(new Uint8Array(await blob.arrayBuffer()), Math.round(dpi))
  }
  const rep = c.stats ? statsReport(c, data) : null
  const findings = rep
    ? [
        rep.rows.length ? statsTsv(rep.rows).trimEnd() : 'No test could be run.',
        ...rep.errors,
        ...rep.notes,
        ...rep.dropped.map((x) => `Left out: ${x.label} (${x.group}): ${x.reason}`),
      ].join('\n')
    : 'No tests (test: none).'
  return { svg, png, findings, view: () => png(dpiFor(fig.width, fig.height, 900)) }
}

const chartContent = async (c: ChartDoc): Promise<Content[]> => {
  const f = await chartFigure(c)
  const bytes = (await f.view()) as Uint8Array<ArrayBuffer>
  return [await image(new Blob([bytes])), text(`Chart ${c.name}\n${f.findings}`)]
}

const showFigure: Handler = async (a) => {
  const d = doc()
  if (a.chart) return chartContent(findChart(d, a.chart as string))
  if (!a.layout) throw new Error('Set `chart` or `layout`')
  const l = findLayout(d, a.layout as string)
  const n = (a.page as number | undefined) ?? 1
  const page = l.pages[n - 1]
  if (!page) throw new Error(`${l.name} has ${l.pages.length} pages`)
  const ids = scopeSamples(d, l.groupId, l.scope)
  const s = a.sample ? findSample(d, a.sample as string) : d.samples[page.sample ?? ids[0] ?? '']
  if (!s) throw new Error('This layout covers no samples')
  await loadForLayout(ids, page.items, s.id)
  const size = pageDims(l.page)
  const problems: PageProblem[] = []
  const png = await exportPng(
    env(),
    layoutSheet(l, page.id),
    s.id,
    dpiFor(size.width, size.height, 1500),
    'page',
    problems,
  )
  return [
    await image(png),
    text(
      [
        `${l.name}, page ${n} of ${l.pages.length}, for ${s.name}`,
        ...problems.map(problemText),
      ].join('\n'),
    ),
  ]
}

/** Load the samples a page draws: its own, those its items name, all of them when it has a chart. */
async function loadForLayout(all: string[], items: LayoutSheet['items'], own: string) {
  const ids = new Set([own])
  for (const it of items) {
    if (it.kind === 'chart') for (const id of all) ids.add(id)
    if ('sample' in it && it.sample) ids.add(it.sample)
    if (it.kind === 'overlay') for (const s of it.series) if (s.sample) ids.add(s.sample)
  }
  for (const id of ids) await ensureLoaded(id)
}

async function tableRows(t: TableDoc) {
  for (const id of scopeSamples(doc(), t.groupId, t.scope)) await ensureLoaded(id)
  const { rows, samples } = await loadTableRows(env(), t)
  return { rows, gates: doc().groups[t.groupId]?.gates ?? {}, pl: paramLabelsOf(samples) }
}

const getTable: Handler = async (a) => {
  const t = findTable(doc(), a.table as string)
  const { rows, gates, pl } = await tableRows(t)
  return serializeTable(t, rows, gates, '\t', pl, { rounded: true, notes: true })
}

const showInApp: Handler = async (a) => {
  const d = doc()
  const s = a.sample ? findSample(d, a.sample as string) : undefined
  if (s) store.set(selectedSampleAtom, s.id)
  const shown = s ?? d.samples[store.get(selectedSampleAtom) ?? '']
  if (a.population !== undefined) {
    store.set(
      selectedPopAtom,
      findPopulation(findGroup(d, undefined, shown), a.population as string),
    )
    store.set(selectedGateAtom, null)
  }
  store.set(viewAtom, a.view as View)
  return `The user now sees the ${a.view} view${s ? ` with ${s.name}` : ''}`
}

/* ------------------------------------------------------------------ changing */

const importTool: Handler = async (a, ctx) => {
  const files = await ctx.list(a.paths as string[])
  const project = files.find((f) => /\.flowstate$/i.test(f.name))
  if (project) throw new Error(`${project.name} is a project: use open_project`)
  const total = files.reduce((n, f) => n + f.size, 0)
  const got: File[] = []
  let read = 0
  for (const f of files) {
    ctx.progress((read / Math.max(1, total)) * 0.5, `Reading ${f.name}`)
    got.push(await ctx.read(f))
    read += f.size
  }
  ctx.progress(0.5, 'Importing')
  const before = past()
  const had = new Set(doc().sampleOrder)
  const group = a.group as string | undefined
  let groupId: string | undefined
  if (group) {
    try {
      groupId = findGroup(doc(), group).id
    } catch {
      groupId = ensureGroup(group)
    }
  }
  const r = await runImport(got, [], groupId, groupId !== undefined)
  store.set(importReportAtom, r)
  claim(
    before,
    (e) => /^(import|rules):/.test(e.coalesce ?? '') || (!!group && e.coalesce === undefined),
  )
  const d = doc()
  const added = d.sampleOrder.filter((id) => !had.has(id)).flatMap((id) => d.samples[id] ?? [])
  return {
    imported: added.map((s) => ({
      name: s.name,
      id: s.id,
      events: s.nEvents,
      group: groupLabel(d.groups[s.groupId]?.name ?? ''),
      compensation: s.compensationId ? 'matrix from the file' : 'none',
    })),
    ...(r.failed.length ? { not_imported: r.failed } : {}),
    ...(r.warnings.length ? { warnings: r.warnings } : {}),
    ...(r.duplicates.length ? { same_name_as_existing: r.duplicates } : {}),
    ...(r.workspaces?.length
      ? {
          opened_for_review: `${r.workspaces.join(', ')}: the user confirms this import in FlowState`,
        }
      : {}),
  }
}

const openProjectTool: Handler = async (a, ctx) => {
  const [f] = await ctx.list([a.path as string])
  if (!f || !/\.flowstate$/i.test(f.name)) throw new Error('Give the path of a .flowstate file')
  const ok = await openProject(
    inTauri()
      ? { file: { name: f.name, path: f.path } }
      : { file: { name: f.name }, data: await ctx.read(f) },
  )
  if (!ok)
    throw new Error('Not opened: the user kept the current project, or the file is not readable')
  return getProject({}, ctx)
}

const updateSamples: Handler = async (a) => {
  const list = pickSamples(doc(), a.samples as string[])
  const tags = (a.tags ?? {}) as Record<string, string | null>
  const name = (a.name as string | undefined)?.trim()
  if (name && list.length !== 1) throw new Error('`name` renames one sample at a time')
  if (!name && !a.group && Object.keys(tags).length === 0)
    throw new Error('Set `name`, `group` or `tags`')
  const key = `claude:${newId()}`
  const label = `Organise ${list.length === 1 ? (list[0] as SampleDoc).name : `${list.length} samples`}`
  if (name) dispatch({ type: 'renameSample', id: (list[0] as SampleDoc).id, name }, label, key)
  for (const s of list)
    for (const [k, value] of Object.entries(tags))
      dispatch({ type: 'setSampleTag', id: s.id, key: k, value }, label, key)
  let moved = ''
  if (a.group) {
    let id: string
    try {
      id = findGroup(doc(), a.group as string).id
    } catch {
      id = newId()
      dispatch({ type: 'addGroup', id, name: a.group as string }, label, key)
    }
    dispatch({ type: 'moveSamples', sampleIds: list.map((s) => s.id), groupId: id }, label, key)
    const g = doc().groups[id]
    moved = `, now in ${groupLabel(g?.name ?? '')} with ${Object.keys(g?.gates ?? {}).length} gates`
  }
  return `Updated ${list.map((s) => doc().samples[s.id]?.name).join(', ')}${moved}`
}

/** Count and percentages of gates in one sample, as text. */
async function countLines(s: SampleDoc, ids: string[]): Promise<string> {
  const g = findGroup(doc(), undefined, s)
  const { total, counts } = await countsOf(s)
  const lines = ids.map((id) => {
    const n = counts[id]
    const parent = g.gates[id]?.parent
    return `${popText(g, id)}: ${n} events, ${share(n, parent ? counts[parent] : total)} % of parent, ${share(n, total)} % of total`
  })
  return `In ${s.name}:\n${lines.join('\n')}`
}

const cleanGateName = (raw: unknown): string | undefined => {
  const n = typeof raw === 'string' ? raw.trim() : ''
  if (n.includes('/')) throw new Error('A population name cannot contain "/"')
  return n || undefined
}

const createGate: Handler = async (a) => {
  const d = doc()
  const given = a.sample ? findSample(d, a.sample as string) : undefined
  const g = findGroup(d, a.group as string | undefined, given)
  if (given && given.groupId !== g.id) throw new Error(`${given.name} is not in group ${g.name}`)
  const s = given ?? samplesOf(d, g.id)[0]
  if (!s) throw new Error(`Group ${g.name} has no samples`)
  const parent = findPopulation(g, a.parent as string | undefined)
  const kind = a.shape as ShapeName | 'boolean'
  const name = cleanGateName(a.name)
  const color = gateColor(Object.keys(g.gates).length)
  const add = (gates: GateDoc[], label: string) =>
    dispatch({ type: 'addGates', groupId: g.id, gates }, label)
  if (kind !== 'quadrant' && !name) throw new Error('Give the gate a `name`')

  if (kind === 'boolean') {
    const ops = ((a.operands as string[] | undefined) ?? []).map((o) => findGate(g, o))
    const op = a.operator as 'and' | 'or' | 'not' | undefined
    if (!op) throw new Error('A boolean gate needs `operator`: and, or, not')
    if (op === 'not' ? ops.length !== 1 : ops.length < 2)
      throw new Error(
        op === 'not' ? '"not" takes one operand' : `"${op}" takes two or more operands`,
      )
    const id = newId()
    const label = freeSiblingName(g.gates, parent, name as string)
    add(
      [{ id, name: label, parent, dims: [], shape: { kind: 'boolean', op, operands: ops }, color }],
      `New gate ${label}`,
    )
    return `Created. ${await countLines(s, [id])}`
  }

  const px = findParam(s, (a.x as string | undefined) ?? fail('Set `x` to a channel or marker'))
  const flat = kind === 'range'
  const py = flat
    ? undefined
    : findParam(s, (a.y as string | undefined) ?? fail('Set `y` to a channel or marker'))
  const siblings = Object.values(g.gates).filter((q) => q.parent === parent)
  // on the scale of the gates already on these axes, so they show on one plot
  const dim = (p: typeof px): Dim => {
    const own = dimOf(d, s, p)
    return siblings.flatMap((q) => q.dims).find((q) => q.param === own.param) ?? own
  }
  const dims = py ? [dim(px), dim(py)] : [dim(px)]
  const geometry = (a.geometry ?? {}) as Geometry
  let gates: GateDoc[]
  if (kind === 'quadrant') {
    const [cx, cy] = await crossing(engine(), dims, geometry)
    const quadId = newId()
    const names = quadNames(px, py ?? px)
    const shapes: Shape[] = [
      // clockwise from the upper left, as `quadNames` lists them
      { kind: 'rect', x: [null, cx], y: [cy, null] },
      { kind: 'rect', x: [cx, null], y: [cy, null] },
      { kind: 'rect', x: [cx, null], y: [null, cy] },
      { kind: 'rect', x: [null, cx], y: [null, cy] },
    ]
    gates = shapes.map((shape, i) => ({
      id: newId(),
      name: freeSiblingName(g.gates, parent, names[i] ?? `Q${i + 1}`),
      parent,
      dims,
      shape,
      color,
      quadId,
    }))
  } else
    gates = [
      {
        id: newId(),
        name: freeSiblingName(g.gates, parent, name as string),
        parent,
        dims,
        shape: await toShape(engine(), kind, dims, geometry),
        color,
      },
    ]
  add(gates, `New gate ${kind === 'quadrant' ? 'quadrant' : (gates[0] as GateDoc).name}`)
  return `Created in group ${groupLabel(g.name)} (${samplesOf(doc(), g.id).length === 1 ? '1 sample' : `${samplesOf(doc(), g.id).length} samples`}). ${await countLines(
    s,
    gates.map((x) => x.id),
  )}`
}

function fail(m: string): never {
  throw new Error(m)
}

const updateGate: Handler = async (a) => {
  const d = doc()
  const only = a.only_for_sample ? findSample(d, a.only_for_sample as string) : undefined
  const g = findGroup(d, a.group as string | undefined, only)
  const id = findGate(g, a.gate as string)
  const gate = g.gates[id] as GateDoc
  const key = `claude:${newId()}`
  const label = `Edit gate ${gate.name}`
  const geometry = a.geometry as Geometry | undefined
  const name = cleanGateName(a.name)
  const color = a.color as string | undefined
  if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('`color` must look like #1a2b3c')
  if (!geometry && !name && !color && a.parent === undefined)
    throw new Error('Set `name`, `color`, `parent` or `geometry`')
  const parent = a.parent === undefined ? undefined : findPopulation(g, a.parent as string)
  if (parent !== undefined && parent !== null) {
    if (parent === id || descendants(g.gates, id).includes(parent))
      throw new Error('A gate cannot be moved under itself')
  }
  // everything is checked and converted before the first change
  const reshaped = new Map<string, Shape>()
  if (geometry) {
    const { shape } = gate
    if (shape.kind === 'boolean') throw new Error('A boolean gate has no geometry')
    if (gate.quadId && shape.kind === 'rect') {
      if (only) throw new Error('A quadrant is moved for all samples, not for one')
      const [cx, cy] = await crossing(engine(), gate.dims, geometry)
      for (const q of Object.values(g.gates)) {
        if (q.quadId !== gate.quadId || q.shape.kind !== 'rect' || !quadSplit(q.shape)) continue
        const at = (
          b: [number | null, number | null],
          v: number,
        ): [number | null, number | null] => (b[0] === null ? [null, v] : [v, null])
        reshaped.set(q.id, { kind: 'rect', x: at(q.shape.x, cx), y: at(q.shape.y, cy) })
      }
    } else if (gate.quadId)
      throw new Error('A tilted quadrant can only be moved in FlowState itself')
    else
      reshaped.set(
        id,
        await toShape(
          engine(),
          shapeName(shape) as Exclude<ShapeName, 'quadrant'>,
          gate.dims,
          geometry,
        ),
      )
  }
  for (const [gateId, shape] of reshaped)
    dispatch(
      only
        ? { type: 'tailorGate', groupId: g.id, sampleId: only.id, gateId, shape }
        : { type: 'updateGate', groupId: g.id, gateId, patch: { shape } },
      label,
      key,
    )
  if (name || color)
    dispatch(
      {
        type: 'updateGate',
        groupId: g.id,
        gateId: id,
        patch: {
          ...(name ? { name: freeSiblingName(g.gates, gate.parent, name, id) } : {}),
          ...(color ? { color } : {}),
        },
      },
      label,
      key,
    )
  if (parent !== undefined)
    dispatch({ type: 'reparentGate', groupId: g.id, gateId: id, parent }, label, key)
  const s = only ?? samplesOf(doc(), g.id)[0]
  const own = Object.keys(g.tailored).filter((k) => g.tailored[k]?.[id] && d.samples[k])
  const note =
    geometry && !only && own.length
      ? `\n${own.length} samples keep their own geometry of this gate: ${own.map((k) => d.samples[k]?.name).join(', ')}`
      : ''
  return `Updated.${s ? ` ${await countLines(s, reshaped.size ? [...reshaped.keys()] : [id])}` : ''}${note}`
}

const deleteGate: Handler = async (a) => {
  const g = findGroup(doc(), a.group as string | undefined)
  const id = findGate(g, a.gate as string)
  const before = new Map(Object.keys(g.gates).map((k) => [k, popText(g, k)]))
  dispatch(
    { type: 'removeGate', groupId: g.id, gateId: id },
    `Delete gate ${g.gates[id]?.name ?? ''}`,
  )
  const now = doc().groups[g.id]?.gates ?? {}
  return `Deleted: ${[...before]
    .filter(([k]) => !now[k])
    .map(([, p]) => p)
    .join(', ')}`
}

const SCALES = {
  linear: 'linear',
  log: 'log',
  logicle: 'logicle',
  biexponential: 'biex',
  arcsinh: 'asinh',
} as const

const setScale: Handler = async (a) => {
  const d = doc()
  const only = a.sample ? findSample(d, a.sample as string) : undefined
  const ref = a.parameter as string
  const s =
    only ??
    allSamples(d).find((x) => {
      try {
        return !!findParam(x, ref)
      } catch {
        return false
      }
    }) ??
    fail(`No sample has a parameter ${ref}`)
  const p = findParam(s, ref)
  const type = SCALES[a.scale as keyof typeof SCALES]
  let spec: TransformSpec = defaultSpecFor(type, p.range > 0 ? p.range : 262144)
  if (spec.type === 'asinh') {
    const cofactor = (a.cofactor as number | undefined) ?? (p.kind === 'mass' ? 5 : 150)
    if (!(cofactor > 0)) throw new Error('`cofactor` must be above 0')
    spec = { type: 'asinh', cofactor }
  }
  if (spec.type === 'logicle' && a.width !== undefined) {
    const w = a.width as number
    if (!(w >= 0 && w <= spec.m / 2)) throw new Error(`\`width\` must be from 0 to ${spec.m / 2}`)
    spec = { ...spec, w }
  }
  const label = `Change scale of ${p.name}`
  const key = `claude:${newId()}`
  if (only)
    dispatch({ type: 'setSampleTransform', sampleId: s.id, param: p.name, spec }, label, key)
  else {
    dispatch({ type: 'setTransformDefault', param: p.name, spec }, label, key)
    for (const x of allSamples(d))
      if (x.transforms[p.name])
        dispatch(
          { type: 'setSampleTransform', sampleId: x.id, param: p.name, spec: null },
          label,
          key,
        )
  }
  return `${paramText(s, p.name)} now has the ${a.scale} scale${only ? ` for ${s.name}` : ' for all samples'}. Existing gates keep the scale they were drawn on.`
}

const setCompensation: Handler = async (a) => {
  const list = pickSamples(doc(), a.samples as string[])
  const want = (a.matrix as string).trim()
  const label = 'Assign compensation'
  const key = `claude:${newId()}`
  if (/^none$/i.test(want))
    dispatch(
      { type: 'assignCompensation', sampleIds: list.map((s) => s.id), compensationId: null },
      label,
      key,
    )
  else if (/^acquisition$/i.test(want)) {
    const without = list.filter((s) => !s.spillover)
    if (without.length)
      throw new Error(`No matrix in the file of: ${without.map((s) => s.name).join(', ')}`)
    for (const { spec, sampleIds } of acquisitionVariants(list)) {
      const s = doc().samples[sampleIds[0] as string] as SampleDoc
      const hit = findAcquisitionDoc(doc(), spec)
      const add: CompDoc = {
        id: newId(),
        name: `${s.name} (acquisition)`,
        spec,
        origin: 'acquisition',
      }
      dispatch(
        {
          type: 'assignCompensation',
          sampleIds,
          compensationId: hit?.id ?? add.id,
          ...(hit ? {} : { add }),
        },
        label,
        key,
      )
    }
  } else {
    const all = Object.values(doc().compensations)
    const hits = all.filter((c) => c.id === want || c.name === want || compLabel(c) === want)
    if (hits.length !== 1)
      throw new Error(
        `${hits.length ? 'Several matrices are' : 'No matrix is'} called ${want}. There are: ${all.map((c) => `${compLabel(c)} (${c.id})`).join(', ') || 'none'}`,
      )
    const c = hits[0] as CompDoc
    const cannot = list.filter((s) => !canApply(c.spec, s.params))
    if (cannot.length)
      throw new Error(
        `${compLabel(c)} has channels missing in: ${cannot.map((s) => s.name).join(', ')}`,
      )
    dispatch(
      { type: 'assignCompensation', sampleIds: list.map((s) => s.id), compensationId: c.id },
      label,
      key,
    )
  }
  return `Compensation of ${list.map((s) => s.name).join(', ')}: ${want}`
}

const runAnalysisTool: Handler = async (a, ctx) => {
  const kind = a.method as AnalysisKind
  const meta = kindMeta(kind)
  const list = pickSamples(doc(), a.samples as string[] | undefined, a.group as string | undefined)
  for (const s of list) await loaded(s)
  const d = doc()
  const first = list[0] as SampleDoc
  const path = popText(
    findGroup(d, undefined, first),
    findPopulation(findGroup(d, undefined, first), a.population as string | undefined),
  )
  const refs = a.parameters as string[]
  const ps = [...new Set(refs.map((r) => findParam(first, r)))]
  const params = ps.map((p) => ({
    param: dimOf(d, first, p).param,
    transform: analysisTransform(p),
  }))
  const given = (a.options ?? {}) as OptionValues
  const known = new Map(meta.fields.map((f) => [f.key, f]))
  const unknown = Object.keys(given).filter((k) => !known.has(k))
  if (unknown.length)
    throw new Error(
      `${meta.title} has no setting ${unknown.join(', ')}. It has: ${meta.fields.map((f) => `${f.key} (${f.label}${f.options ? `: ${f.options.map((o) => o.value).join('/')}` : ''}, default ${f.default ?? 'automatic'})`).join('; ')}`,
    )
  const runs = d.stepOrder.flatMap((id) => (d.steps[id] ? [d.steps[id].name] : []))
  const columns = d.stepOrder.flatMap((id) => d.steps[id]?.columns ?? [])
  const taken = new Set([...runs, ...columns, ...list.flatMap((s) => s.params.map((p) => p.name))])
  const form: FormState = {
    kind,
    name: (a.name as string | undefined)?.trim() || uniqueName(meta.title, taken),
    inputs: list.map((s) => {
      const own = refs.map((r) => findParam(s, r))
      const mine = params.map((p, i) => ({ ...p, param: own[i]?.name ?? p.param }))
      return {
        sampleId: s.id,
        population: findPopulation(findGroup(d, undefined, s), path),
        ...(mine.some((m, i) => m.param !== params[i]?.param) ? { params: mine } : {}),
      }
    }),
    params,
    allEvents: false,
    maxEvents: (a.max_events as number | undefined) ?? meta.defaultMax,
    seed: (a.seed as number | undefined) ?? DEFAULT_SEED,
    options: { ...defaultOptions(kind), ...given },
  }
  const sizes = list.map((s) => s.nEvents)
  const cap = perSampleCap(kind, form.maxEvents, list.length, sizes)
  const fit = sizes.reduce((n, z) => n + Math.min(cap, z), 0)
  const problems = validateForm(form, { n: fit, takenNames: taken, runNames: runs })
  const e = engine()
  const memory =
    e.kind === 'wasm'
      ? runMemoryProblem(
          {
            kind,
            total: sizes.reduce((n, z) => n + z, 0),
            fit,
            params: params.length,
            options: form.options as Record<string, unknown>,
          },
          loadedEventBytes(),
        )
      : null
  if (memory) problems.push(memory.message)
  if (problems.length) throw new Error(problems.join('\n'))

  let stepId = ''
  let last = 0
  const off = useSteps.subscribe((s) => {
    const f = s.progress[stepId]?.fraction
    if (f === undefined || Date.now() - last < 1000) return
    last = Date.now()
    ctx.progress(f, `${form.name}: ${Math.round(f * 100)} %`)
  })
  const cancel = () => {
    if (stepId) cancelStep(stepId)
  }
  ctx.signal.addEventListener('abort', cancel)
  try {
    const id = await runAnalysis(
      buildSpec(form, sizes),
      (sid) => {
        stepId = sid
        if (ctx.signal.aborted) cancel()
      },
      { label: `${LABEL}Run ${form.name}` },
    )
    const step = doc().steps[id]
    const r = useSteps.getState().results[id]
    const result = r?.kind === 'analysis' ? r.value : undefined
    const c = clusterSummary(result)
    const out = [
      `${form.name} finished. New parameters: ${(step?.columns ?? []).join(', ')}`,
      ...(result
        ? [`Events used: ${result.n_used}${result.n_total ? ` of ${result.n_total}` : ''}`]
        : []),
      ...(result?.explained_variance?.length
        ? [
            `Variance explained: ${result.explained_variance.map((v) => `${short(v * 100)} %`).join(', ')}`,
          ]
        : []),
    ]
    if (c) {
      const all = c.counts.reduce((n, v) => n + v, 0)
      out.push(
        '',
        'Clusters, with the median of each marker on its analysis scale:',
        tsv([
          [
            'cluster',
            'events',
            'percent',
            ...ps.slice(0, c.d).map((p) => markerName(p.name, p.stain)),
          ],
          ...c.counts.map((n, i) => [
            i + 1,
            n,
            share(n, all),
            ...c.medians.slice(i * c.d, (i + 1) * c.d).map((v) => num(v)),
          ]),
        ]),
      )
    }
    return out.join('\n')
  } finally {
    off()
    ctx.signal.removeEventListener('abort', cancel)
  }
}

const createTable: Handler = async (a) => {
  const d = doc()
  const g = findGroup(d, a.group as string | undefined)
  const ref = samplesOf(d, g.id)[0]
  const columns = (
    a.columns as { population?: string; statistic: string; parameter?: string; label?: string }[]
  ).map((c): TableColumn => {
    const value = (STAT_NAMES as readonly string[]).includes(c.statistic) && c.statistic !== 'count'
    if (value && !c.parameter) throw new Error(`${c.statistic} needs a \`parameter\``)
    if (value && !ref)
      throw new Error(`Group ${g.name} has no samples to look ${c.parameter} up in`)
    return {
      id: newId(),
      population: findPopulation(g, c.population),
      stat: c.statistic as TableColumn['stat'],
      param: value && ref ? dimOf(d, ref, findParam(ref, c.parameter as string)).param : null,
      label: c.label ?? '',
    }
  })
  const name = freeName(
    (a.name as string).trim() || 'Table',
    new Set(allTables(d).map((t) => t.name)),
  )
  const table: TableDoc = {
    id: newId(),
    name,
    groupId: g.id,
    ...(a.all_groups ? { scope: 'all' as const } : {}),
    columns,
  }
  dispatch({ type: 'addTable', table }, `New table ${name}`)
  return [
    text(`Created table ${name}.`),
    text((await getTable({ table: table.id }, {} as ToolContext)) as string),
  ]
}

/** `tag:x` and `keyword:x` as charts name them. */
const keyOf = (v: string): string =>
  /^(group|none)$/.test(v)
    ? v
    : v.startsWith('tag:')
      ? v
      : v.startsWith('keyword:')
        ? `kw:${v.slice(8)}`
        : fail(`${v}: use group, tag:<name> or keyword:<name>`)

const createChart: Handler = async (a) => {
  const d = doc()
  const t = findTable(d, a.table as string)
  const cols = t.columns.filter(plottable)
  const picked = ((a.columns as number[] | undefined) ?? []).map(
    (n) => cols[n - 1] ?? fail(`Table ${t.name} has ${cols.length} columns to draw`),
  )
  const name = freeName(
    (a.name as string).trim() || 'Chart',
    new Set(allCharts(d).map((c) => c.name)),
  )
  const test = a.test as 'none' | 'parametric' | 'nonparametric' | undefined
  const base = defaultChart(newId(), name, t, false)
  const chart: ChartDoc = {
    ...base,
    groupBy: keyOf((a.group_by as string | undefined) ?? 'group'),
    kind: (a.kind as ChartDoc['kind'] | undefined) ?? 'box',
    ...(picked.length ? { columnIds: picked.map((c) => c.id) } : {}),
    ...(test && test !== 'none' ? { stats: true, test } : {}),
    ...(a.pair_by ? { pairBy: keyOf(a.pair_by as string) } : {}),
  }
  dispatch({ type: 'addChart', chart }, `New chart ${name}`)
  return chartContent(chart)
}

const strategyPage: Handler = async (a) => {
  const d = doc()
  const s = findSample(d, a.sample as string)
  const g = findGroup(d, undefined, s)
  if (Object.keys(g.gates).length === 0) throw new Error(`Group ${g.name} has no gates to show`)
  const pop = findPopulation(g, a.population as string | undefined)
  const layout = allLayouts(d).find((l) => l.groupId === g.id) ?? null
  const before = past()
  const made = addStrategyPage(
    s,
    { ...DEFAULT_STRATEGY, exclude: excludeOutside(g, pop) },
    layout,
    layout?.pages.at(-1)?.id ?? null,
  )
  if (!made) throw new Error('The page could not be made')
  // nothing else can have come in between: the page is made in one go
  claim(before, () => true)
  const l = doc().layouts[made.layoutId]
  const page = (l?.pages.findIndex((p) => p.id === made.pageId) ?? 0) + 1
  return showFigure({ layout: made.layoutId, page, sample: s.id }, {} as ToolContext)
}

/* ------------------------------------------------------------------ files */

const exportTool: Handler = async (a, ctx) => {
  const d = doc()
  const path = a.path as string
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''
  const what = ['table', 'chart', 'layout', 'population'].filter((k) => a[k] !== undefined)
  if (what.length !== 1) throw new Error('Set one of `table`, `chart`, `layout` or `population`')
  const wrong = (ok: string): never => fail(`A ${what[0]} is saved as ${ok}, not .${ext}`)
  const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer())
  let data: Uint8Array | string
  const notes: PageProblem[] = []
  if (a.table !== undefined) {
    const t = findTable(d, a.table as string)
    if (!['csv', 'tsv', 'xlsx'].includes(ext)) wrong('.csv, .tsv or .xlsx')
    const { rows, gates, pl } = await tableRows(t)
    data =
      ext === 'xlsx'
        ? xlsxWorkbook([tableSheet(t, rows, gates, pl)])
        : serializeTable(t, rows, gates, ext === 'tsv' ? '\t' : ',', pl)
  } else if (a.chart !== undefined) {
    const c = findChart(d, a.chart as string)
    if (!['png', 'svg'].includes(ext)) wrong('.png or .svg')
    const f = await chartFigure(c)
    data = ext === 'svg' ? f.svg : await f.png(c.dpi ?? 300)
  } else if (a.layout !== undefined) {
    const l = findLayout(d, a.layout as string)
    if (!['pdf', 'png', 'svg'].includes(ext)) wrong('.pdf, .png or .svg')
    const all = scopeSamples(d, l.groupId, l.scope)
    const ids = a.samples ? pickSamples(d, a.samples as string[]).map((s) => s.id) : all
    if (!ids[0]) throw new Error('This layout covers no samples')
    const n = a.page as number | undefined
    const pages = n === undefined ? l.pages : l.pages.slice(n - 1, n)
    if (pages.length === 0) throw new Error(`${l.name} has ${l.pages.length} pages`)
    for (const p of pages) for (const id of ids) await loadForLayout(all, p.items, p.sample ?? id)
    if (ext === 'pdf')
      data = await bytes(
        await exportPdf(
          env(),
          n === undefined ? layoutSheets(l) : pages.map((p) => layoutSheet(l, p.id)),
          ids,
          {
            signal: ctx.signal,
            onProgress: (p) => ctx.progress(p.done / Math.max(1, p.total), p.label),
            meta: { title: l.name },
            problems: notes,
            skipEmpty: true,
          },
        ),
      )
    else {
      if (pages.length > 1) throw new Error(`Set \`page\`: .${ext} holds one page`)
      const p = pages[0] as (typeof pages)[number]
      const make = ext === 'png' ? exportPng : exportSvg
      data = await bytes(
        ext === 'png'
          ? await exportPng(env(), layoutSheet(l, p.id), p.sample ?? ids[0], 300, 'page', notes)
          : await make(env(), layoutSheet(l, p.id), p.sample ?? ids[0], 300),
      )
    }
  } else {
    if (ext !== 'fcs' && ext !== 'csv') wrong('.fcs or .csv')
    const names = a.samples as string[] | undefined
    if (names?.length !== 1) throw new Error('Set `samples` to the one sample to take events from')
    const s = findSample(d, names[0] as string)
    data = await engine().exportEvents({
      sample: await loaded(s),
      gates: toEngineGates(gatesForSample(d, s.id)),
      population: findPopulation(findGroup(d, undefined, s), a.population as string),
      format: ext as 'fcs' | 'csv',
      compensated: s.compensationId !== null,
      file_name: baseName(path),
    })
  }
  // replacing a file changes what is on disk: only with Read and edit
  const saved = await ctx.write(path, data, a.overwrite === true && settings().claude === 'edit')
  return [`Saved ${saved}`, ...notes.map(problemText)].join('\n')
}

const saveTool: Handler = async (a, ctx) => {
  const file = useProjectFile.getState().file
  const path = a.path as string | undefined
  if (!path) {
    if (!inTauri() || !hasLocation(file))
      throw new Error(
        'This project has no file FlowState can write to by itself yet: give a `path`',
      )
    if (!(await saveProject())) throw new Error('Not saved; FlowState shows the reason')
    return `Saved ${useProjectFile.getState().file?.path ?? ''}`
  }
  if (!/\.flowstate$/i.test(path)) throw new Error('The path must end in .flowstate')
  if (useRuntime.getState().importing > 0)
    throw new Error('An import is still running; save after it')
  const saved = doc()
  const written = await ctx.write(path, await exportBundle(saved), a.overwrite === true)
  // the desktop app goes on saving to this file; a browser page only knows its name
  if (inTauri()) markSaved(saved, { name: baseName(written), path: written })
  return inTauri() ? `Saved ${written}` : `Saved a copy as ${written}`
}

const undoTool: Handler = async (a, ctx) => {
  const n = (a.steps as number | undefined) ?? 1
  const done: string[] = []
  for (let i = 0; i < n; i++) {
    const { past: p, future } = useWorkspace.getState().history
    const next = a.redo ? future[0] : p.at(-1)
    if (next && !next.label?.startsWith(LABEL) && !a.include_user_changes) {
      done.push(
        `Stopped: the next change is the user's own (${next.label ?? commandLabel(next.command)})`,
      )
      break
    }
    const t = a.redo
      ? redoWithFeedback()
      : await undoWithFeedback((message) => {
          ctx.progress(0, 'Waiting for the user to answer in FlowState')
          return askConfirm({
            title: 'Undo the import?',
            message: `Claude asks to undo an import. ${message}`,
            confirmLabel: 'Undo import',
            danger: true,
          })
        })
    if (t === null) {
      done.push('The user kept the import')
      break
    }
    done.push(t)
    if (!/^(Undid|Redid)/.test(t)) break
  }
  return done.join('\n')
}

export const HANDLERS: Record<string, { run: Handler; edits: boolean }> = {
  get_project: { run: getProject, edits: false },
  get_sample: { run: getSample, edits: false },
  get_statistics: { run: getStatistics, edits: false },
  get_gates: { run: getGates, edits: false },
  get_histogram: { run: getHistogram, edits: false },
  show_plot: { run: showPlot, edits: false },
  show_figure: { run: showFigure, edits: false },
  get_table: { run: getTable, edits: false },
  show_in_app: { run: showInApp, edits: false },
  export_file: { run: exportTool, edits: false },
  import_files: { run: importTool, edits: true },
  open_project: { run: openProjectTool, edits: true },
  update_samples: { run: updateSamples, edits: true },
  create_gate: { run: createGate, edits: true },
  update_gate: { run: updateGate, edits: true },
  delete_gate: { run: deleteGate, edits: true },
  set_scale: { run: setScale, edits: true },
  set_compensation: { run: setCompensation, edits: true },
  run_analysis: { run: runAnalysisTool, edits: true },
  create_table: { run: createTable, edits: true },
  create_chart: { run: createChart, edits: true },
  create_strategy_page: { run: strategyPage, edits: true },
  save_project: { run: saveTool, edits: true },
  undo: { run: undoTool, edits: true },
}

/** Changes run one after another, in the order they were asked for. */
let edits: Promise<unknown> = Promise.resolve()

/** Run a tool. Rejects with a message for Claude when it cannot be done. */
export async function runTool(name: string, args: unknown, ctx: ToolContext): Promise<Content[]> {
  const h = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined
  if (!h) throw new Error(`This version of FlowState has no tool ${name}: update FlowState`)
  if (h.edits && settings().claude !== 'edit')
    throw new Error(
      'FlowState is open to Claude for reading only. The user can allow changes in Settings > Claude > Read and edit.',
    )
  const go = () => {
    ctx.signal.throwIfAborted()
    // the bridge has checked them against the tool's schema
    return h.run((args ?? {}) as Args, ctx)
  }
  let out: Awaited<ReturnType<Handler>>
  if (h.edits) {
    const mine = edits.then(go, go)
    edits = mine.catch(() => undefined)
    out = await mine
  } else out = await go()
  if (Array.isArray(out)) return out as Content[]
  return [text(typeof out === 'string' ? out : JSON.stringify(out))]
}
