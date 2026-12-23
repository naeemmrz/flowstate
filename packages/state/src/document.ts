import type {
  CompSpec,
  Dim,
  Gate,
  ParamInfo,
  Shape,
  StatName,
  TransformSpec,
} from '@flowstate/schemas'
import { v7 as uuidv7 } from 'uuid'

export const newId = (): string => uuidv7()
export const DEFAULT_GROUP_ID = 'all-samples'

export type PlotKind = 'density' | 'contour' | 'dot' | 'histogram'

/** Axes and style remembered per population: the plot you see when you open that population. */
export interface PlotView {
  x: Dim
  y: Dim | null
  kind: PlotKind
  xRange: [number, number] | null
  yRange: [number, number] | null
  /** Histogram overlay: more traces (other samples or populations) drawn on the same axes. */
  overlay?: PlotOverlay
  /** Contour options of this plot (contour kind); unset fields take `DEFAULT_CONTOUR`. */
  contour?: ContourOptions
}

/** Extra histogram traces of the Gating view; the plotted population is always the first trace. */
export interface PlotOverlay {
  series: OverlaySeries[]
  norm?: HistNorm | null
}

export interface GateDoc extends Gate {
  color?: string
  /** Quadrant gates created together share a quad id so their split lines move together. */
  quadId?: string
  /**
   * Set when an arm of a quadrant's cross is tilted: the gate is then a polygon wedge of that corner
   * (`part`) between two arms meeting at (`cx`, `cy`) in scale units. The right arm is turned `h`
   * degrees and the top arm `v`; the left and bottom arms `hl` and `vb` (absent: in line with the
   * right and top arms, as projects before four-arm quadrants have it). Absent for straight
   * quadrants (plain rectangles).
   */
  quadTilt?: {
    part: 'ul' | 'ur' | 'll' | 'lr'
    cx: number
    cy: number
    h: number
    v: number
    hl?: number
    vb?: number
    /** Scale units per unit of the angle's axes (the axes' full widths), so degrees read as drawn. */
    ux?: number
    uy?: number
  }
  /** Analysis run (step id) a cluster or embedding gate was made from; deleting the run removes it. */
  stepId?: string
}

export interface GroupDoc {
  id: string
  name: string
  gates: Record<string, GateDoc>
  gateOrder: string[]
  views: Record<string, PlotView>
  /** Per-sample geometry that overrides the group gate ("tailored" gates). */
  tailored: Record<string, Record<string, Shape>>
  /** Compensation controls (single stains, unstained): left out of analysis runs and all-sample exports by default. */
  controls?: boolean
  /** Rule that fills the group from sample metadata; re-applied to newly imported samples. */
  rule?: GroupRule
}

/** Samples whose `field` (`name`, `kw:<keyword>` or `tag:<tag>`) matches `value`. */
export interface GroupRule {
  field: string
  op: 'contains' | 'equals' | 'regex'
  value: string
}

export interface SampleDoc {
  id: string
  name: string
  nEvents: number
  params: ParamInfo[]
  keywords: Record<string, string>
  spillover: CompSpec | null
  /** The user removed the spillover matrix from the file (`spillover` is null, the keywords still hold it). */
  spilloverRemoved?: boolean
  /** Key of the stored FCS bytes in the project store (never the bytes themselves). */
  fcsKey: string
  groupId: string
  compensationId: string | null
  transforms: Record<string, TransformSpec>
  tags: Record<string, string>
  /** Loaded as a subsample: every n-th event of the stored file (`nEvents` counts the kept ones). */
  every?: number
  /** Channel mapping: gate parameter name -> this sample's parameter that stands in for it (other panels). */
  paramMap?: Record<string, string>
}

/** A recorded analysis step that produces derived parameters; replayed in order when a project is reopened. */
export type StepKind = 'analysis' | 'qc' | 'bead' | 'debarcode' | 'gauss'
export interface StepDoc {
  id: string
  kind: StepKind
  name: string
  /** Document sample ids the step ran on. */
  sampleIds: string[]
  /** Engine request with document sample ids in place of engine ids (see runtime/steps.ts). */
  request: Record<string, unknown>
  /** Names of the derived columns this step writes (for display and cleanup). */
  columns: string[]
  /** Small result summary for the explorer (clusters, flowsom layout, qc report); recomputed on replay. */
  summary: unknown
  createdAt: number
}

export interface CompDoc {
  id: string
  name: string
  spec: CompSpec
  origin: 'acquisition' | 'manual' | 'controls' | 'import'
  /** Group the matrix was made for (edited copies, imports); absent for shared or legacy matrices. */
  groupId?: string
  /** For a matrix computed from controls: the events each control contributed (shown, not used). */
  fromControls?: FromControls
  /** For an edited copy: the matrix it was copied from (its name and values then), so the copy's
   * changes are shown against it and can be undone in one step. */
  editedFrom?: { name: string; spec: CompSpec }
}

/** How a matrix was computed from single-stain controls, kept so the choice can be checked. */
export interface FromControls {
  /** Unstained control (sample name) whose medians were the negatives; null: each control's own. */
  unstained: string | null
  controls: {
    sample: string
    detector: string
    events: number
    /** Events left out because a detector sat at the top of its range. */
    saturated: number
    positive: number
    negative: number
    /** Medians of the stained detector in the positive and negative events. */
    posMedian: number
    negMedian: number
  }[]
}

/**
 * Which groups' samples a table or layout covers: the listed groups, or every group ('all').
 * Unset means the home group only.
 */
export type GroupScope = 'all' | string[]

export type TableStat =
  | StatName
  | 'percent_parent'
  | 'percent_total'
  | 'percent_grandparent'
  /** % of the ancestor `ancestor` (null: all events). */
  | 'percent_ancestor'
  /** Cells/µL: events in the population / events in the beads population (`ancestor`) x beads per test / volume (µL). */
  | 'absolute_count'
  /** Arithmetic on other columns (`formula`, letters A, B… are `refs`). */
  | 'formula'

export interface TableColumn {
  id: string
  /** Gate id in the table's home group, or null for all events. */
  population: string | null
  stat: TableStat
  param: string | null
  /** Value statistics: `scale` = of the values as displayed (transformed); absent = data values. */
  space?: 'scale'
  label: string
  /** Path of the population when its gate was deleted; the column stays with empty cells. */
  missing?: string
  /** Gate names from the root to `population`: other groups resolve the column by this path. */
  path?: string[]
  /** `percent_ancestor`: gate id of the reference population (null: all events), and its path; `absolute_count`: the beads population. */
  ancestor?: string | null
  ancestorPath?: string[]
  /** `formula`: expression over A, B, C… (`A/B`, `A*100/B`); `refs` are the column ids they stand for. */
  formula?: string
  refs?: string[]
}
/** Columns saved under a name, applied to any table; populations resolve by path. */
export interface TableTemplate {
  id: string
  name: string
  columns: TableColumn[]
}
/** Items of a layout page saved under a name, applied to any layout; populations resolve by path. */
export interface LayoutTemplate {
  id: string
  name: string
  /** Page geometry the items were placed on. */
  page: { width: number; height: number }
  items: LayoutItem[]
}
export interface TableDoc {
  id: string
  name: string
  /** Home group: column population ids are its gate ids. */
  groupId: string
  /** Groups whose samples are rows (unset: the home group). */
  scope?: GroupScope
  columns: TableColumn[]
  /** Fixed decimals (0-6) for non-count values in the grid and exports; absent = 4 significant digits. */
  decimals?: number
  /** Export headers carry the full population path instead of the short on-screen name. */
  headerPaths?: boolean
  /** Export text is ASCII only ("·" becomes "-"), for Prism and older tools. */
  asciiHeaders?: boolean
  /** Prism data sets: by `group`, `kw:<keyword>` or `tag:<tag>`; unset = one column per sample. */
  prismGroupBy?: string
}

/** Marker shapes of the sample points of a chart. */
export type ChartMarker = 'circle' | 'square' | 'triangle' | 'diamond'

/** A statistics chart (box, bar, strip, violin or paired before/after dots per group) of columns of a table. */
export interface ChartDoc {
  id: string
  name: string
  /** Table whose columns (and rows: one per sample) feed the chart. */
  tableId: string
  /** Ids of the table's columns drawn, one panel each. */
  columnIds: string[]
  kind: 'box' | 'bar' | 'strip' | 'violin' | 'paired'
  /** `none` (all samples one group), `group`, `kw:<keyword>` or `tag:<tag>`. */
  groupBy: string
  /**
   * Manual order of the groups: the group's key (a group's id, or the keyword / tag value; names
   * of older files still match); unset = alphabetical, groups not listed go last.
   */
  groupOrder?: string[]
  /** Sample ids behind each key of `groupOrder` (keywords and tags), so an edited value keeps its place. */
  groupSamples?: Record<string, string[]>
  /** Bars: mean +/- SD or SEM. */
  error?: 'sd' | 'sem'
  /** Samples drawn as points over boxes, bars and violins (default on). */
  points?: boolean
  log?: boolean
  /** Tests between groups, with brackets (default off). */
  stats?: boolean
  test?: 'parametric' | 'nonparametric'
  adjust?: 'bh' | 'holm' | 'sidak' | 'tukey' | 'dunnett'
  /** Two-way ANOVA: second factor, `kw:<keyword>` or `tag:<tag>` (the first is `groupBy`); unpaired parametric tests only. */
  factor2?: string
  /** `kw:<keyword>` or `tag:<tag>` matching samples across groups for paired tests. */
  pairBy?: string
  /** Paired tests: a key naming several samples is an error (default), or the replicates are averaged per key. */
  pairAverage?: boolean
  /** Dunnett: key of the control group (default: the first group). */
  control?: string
  /** Y axis title; unset = "<statistic> of <population>" with its unit. */
  yLabel?: string
  /** Figure size in mm (default 90 x 60) and base font size in pt (default 8); text and marks scale with it. */
  widthMm?: number
  heightMm?: number
  fontPt?: number
  /** Resolution of PNG export (default 300). */
  dpi?: 300 | 600
  /** SVG file: embed the font (default on; off keeps a plain font-family) and draw no background (default: white). */
  svgEmbedFont?: boolean
  svgTransparent?: boolean
  /** Bracket text (default stars). */
  bracketText?: 'stars' | 'p' | 'both'
  hideNs?: boolean
  /** Pairs drawn as brackets, as `<keyA>|<keyB>`; unset = every comparison (only the significant ones above 6). */
  pairsShown?: string[]
  /** Gridlines (default on). */
  grid?: boolean
  /** Y axis range; unset = automatic with 5 % headroom. */
  yMin?: number
  yMax?: number
  /** Per group (by key): colour and marker; `palette` replaces the default colours. */
  groupStyle?: Record<string, { color?: string; marker?: ChartMarker }>
  palette?: string[]
  /** Strip and paired plots: mean with SD or SEM whiskers (default none: the mean line only). */
  meanError?: 'none' | 'sd' | 'sem'
  legend?: boolean
  /** Several columns: one panel each (default) or side by side on one axis. */
  layout?: 'panels' | 'grouped'
  /** Values divided by (fold) or reduced by (difference) the mean of this group (key) before plotting and testing. */
  normalize?: { to: string; mode: 'fold' | 'diff' }
}

export type PageSizeName = 'a4' | 'letter' | '16:9' | 'custom'
/** `'rainbow'` is a retired name still accepted from old files and settings; it is read as `'flowstate'`. */
export type ColorMapName =
  | 'viridis'
  | 'inferno'
  | 'magma'
  | 'plasma'
  | 'cividis'
  | 'turbo'
  | 'pseudocolor'
  | 'rainbow'
  | 'grayscale'
  | 'flowstate'

/** Contour plot options; unset fields take `DEFAULT_CONTOUR`. */
export interface ContourOptions {
  /** Number of levels (3-20). */
  contourLevels?: number
  /** Smoothing as a Gaussian sigma in density bins (0-4). */
  contourSmooth?: number
  /** Events below the lowest level are drawn as dots. */
  contourOutliers?: boolean
  /** Line width in points (0.5-3). */
  contourWidth?: number
  /** One colour (ink) or lines coloured along the plot's colour map. */
  contourColorBy?: 'single' | 'level'
  /** Fill between levels. */
  contourFill?: boolean
}

export const DEFAULT_CONTOUR: Required<ContourOptions> = {
  contourLevels: 9,
  contourSmooth: 1,
  contourOutliers: true,
  contourWidth: 1,
  contourColorBy: 'single',
  contourFill: false,
}
export const CONTOUR_LIMITS = {
  levels: [3, 20],
  smooth: [0, 4],
  width: [0.5, 3],
} as const

/** Contour options with a plot's overrides over the page style, defaults for the rest, ranges enforced. */
export function resolveContour(
  style?: ContourOptions | null,
  item?: { [K in keyof ContourOptions]?: ContourOptions[K] | null } | null,
): Required<ContourOptions> {
  const pick = <K extends keyof ContourOptions>(k: K): Required<ContourOptions>[K] =>
    (item?.[k] ?? style?.[k] ?? DEFAULT_CONTOUR[k]) as Required<ContourOptions>[K]
  const lim = (v: number, [lo, hi]: readonly [number, number], d: number) =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d
  return {
    contourLevels: Math.round(
      lim(pick('contourLevels'), CONTOUR_LIMITS.levels, DEFAULT_CONTOUR.contourLevels),
    ),
    contourSmooth: lim(pick('contourSmooth'), CONTOUR_LIMITS.smooth, DEFAULT_CONTOUR.contourSmooth),
    contourOutliers: pick('contourOutliers'),
    contourWidth: lim(pick('contourWidth'), CONTOUR_LIMITS.width, DEFAULT_CONTOUR.contourWidth),
    contourColorBy: pick('contourColorBy') === 'level' ? 'level' : 'single',
    contourFill: pick('contourFill'),
  }
}

/** Page geometry in points (1/72 inch); the same unit is used for item boxes and SVG user units. */
export interface LayoutPage {
  size: PageSizeName
  orientation: 'landscape' | 'portrait'
  /** Used when size is 'custom'; otherwise derived from size + orientation. */
  width: number
  height: number
}

export interface LayoutStyle extends ContourOptions {
  fontFamily: string
  axisFont: number
  tickFont: number
  gateLabelFont: number
  dotSize: number
  /** Marker shape for dot and density plots. */
  pointShape: 'circle' | 'square'
  colorMap: ColorMapName
  showGates: boolean
  showGateLabels: boolean
  /** Page defaults for axis titles and tick labels (unset: shown); plots may override them. */
  showTitle?: boolean
  showXLabel?: boolean
  showYLabel?: boolean
  showXTicks?: boolean
  showYTicks?: boolean
  /** Mark gates tailored for the drawn sample with "†" and a footnote (unset: on). */
  markTailored?: boolean
  /**
   * Sample names on the pages (titles, {sample}, overlay legends) drop the prefix that every sample
   * of the layout shares, cut at a separator (unset: off). File names are never shortened.
   */
  trimSamplePrefix?: boolean
  /** Text removed from sample names on the pages wherever it appears (unset or empty: none). */
  sampleNameRemove?: string
}

/** Per-plot axis text overrides; unset (or null) follows the layout style. */
export interface LayoutAxisToggles {
  /** The plot's title line (default: its population and event count, or the text typed). */
  showTitle?: boolean | null
  showXLabel?: boolean | null
  showYLabel?: boolean | null
  showXTicks?: boolean | null
  showYTicks?: boolean | null
}

/** Axis limits in data units (before the axis transform); a null end is fitted automatically. */
export type AxisLimits = [number | null, number | null]

export interface LayoutItemBase {
  id: string
  x: number
  y: number
  w: number
  h: number
  /** Moved or resized by hand: a full page is then never re-tiled automatically (Tidy clears it). */
  placed?: boolean
  /** Clockwise turn in degrees about the centre of the box (unset: 0). */
  rotation?: number
}

/** Plot of a population (the events inside it). `sample: null` means "the sample being iterated". */
export interface LayoutPlotItem extends LayoutItemBase, LayoutAxisToggles {
  kind: 'plot'
  sample: string | null
  population: string | null
  x_dim: Dim
  y_dim: Dim | null
  plotKind: PlotKind
  xRange: [number, number] | null
  yRange: [number, number] | null
  title: string | null
  /** Dot size override in points for dot plots; unset uses the layout style. */
  dotSize?: number | null
  /** Marker shape override for dot and density plots; unset uses the layout style. */
  pointShape?: 'circle' | 'square' | null
  /** Colour map and gate display overrides; unset uses the layout style. */
  colorMap?: ColorMapName | null
  showGates?: boolean | null
  showGateLabels?: boolean | null
  /** Axis limits in data units; they win over `xRange` / `yRange` (scale units). */
  xLim?: AxisLimits | null
  yLim?: AxisLimits | null
  /** Histogram y scale: % of max (default), counts, or % of total events. */
  histNorm?: HistNorm | null
  /** Gate names from the root to `population`: samples of other groups resolve it by this path. */
  path?: string[]
  /** Contour plot options; unset (or null) follows the layout style. */
  contourLevels?: number | null
  contourSmooth?: number | null
  contourOutliers?: boolean | null
  contourWidth?: number | null
  contourColorBy?: 'single' | 'level' | null
  contourFill?: boolean | null
}

export interface OverlaySeries {
  sample: string | null
  population: string | null
  color: string
  label: string | null
  /** Gate names from the root to `population` (see `LayoutPlotItem.path`). */
  path?: string[]
}
export interface LayoutOverlayItem extends LayoutItemBase, LayoutAxisToggles {
  kind: 'overlay'
  x_dim: Dim
  xRange: [number, number] | null
  series: OverlaySeries[]
  title: string | null
  /** Legend inside the plot box (default) or outside it, at the top right. */
  legend?: 'inside' | 'outside'
  /** X axis limits in data units; they win over `xRange`. */
  xLim?: AxisLimits | null
  /** Y scale: each series as % of its max (default), counts, or % of its total. */
  histNorm?: HistNorm | null
}

export type HistNorm = 'max' | 'count' | 'total'

export interface LayoutTextItem extends LayoutItemBase {
  kind: 'text'
  text: string
  fontSize: number
  bold: boolean
  color: string
  align: 'left' | 'center' | 'right'
}

export type LayoutStat = 'count' | 'percent_parent' | 'percent_total' | StatName
export interface LayoutTableItem extends LayoutItemBase {
  kind: 'table'
  sample: string | null
  populations: (string | null)[]
  stats: LayoutStat[]
  param: string | null
  fontSize: number
  /** Fixed decimals (0-6) for non-count values, as in Tables; unset = 4 significant digits. */
  decimals?: number | null
  /** Per population: gate names from the root (null for all events). */
  paths?: (string[] | null)[]
}

/** Population name with its count and % of parent. */
export interface LayoutLabelItem extends LayoutItemBase {
  kind: 'label'
  sample: string | null
  population: string | null
  fontSize: number
  path?: string[]
}

/** A saved statistics chart (Tables > Charts), drawn once per page; it spans samples. */
export interface LayoutChartItem extends LayoutItemBase {
  kind: 'chart'
  chartId: string
  /** Show the chart's name above it (default on). */
  showTitle?: boolean
}

/**
 * A straight line or arrow. The box is the line laid out flat: `w` is its length, running along
 * the middle of the box from left to right; `rotation` turns it to any direction.
 */
export interface LayoutLineItem extends LayoutItemBase {
  kind: 'line'
  color: string
  /** Stroke width in points. */
  strokeWidth: number
  /** Arrow heads: at the end (right), the start (left), both, or none (a plain line). */
  head: 'end' | 'start' | 'both' | 'none'
  dashed?: boolean
}

export type LayoutItem =
  | LayoutPlotItem
  | LayoutOverlayItem
  | LayoutTextItem
  | LayoutTableItem
  | LayoutLabelItem
  | LayoutChartItem
  | LayoutLineItem

/** One page of a layout. Items are drawn in array order (last on top). */
export interface LayoutPageDoc {
  id: string
  items: LayoutItem[]
  /**
   * The sample this page is drawn for. Unset (or null) means the page repeats for every sample in
   * the layout's group. Items bound to "the iterated sample" follow the page's sample.
   */
  sample?: string | null
}

/**
 * A multi-page figure. Every page shares the page geometry and style. Population ids are the home
 * group's gate ids; samples of other groups in `scope` resolve them by path.
 */
export interface LayoutDoc {
  id: string
  name: string
  groupId: string
  /** Groups whose samples the layout iterates over (unset: the home group). */
  scope?: GroupScope
  page: LayoutPage
  style: LayoutStyle
  pages: LayoutPageDoc[]
}

/**
 * One page of a layout, shaped like a single-page layout: what the canvas edits and the renderer
 * draws. `pageId` is unset only for ad-hoc sheets (tests, previews).
 */
export type LayoutSheet = Omit<LayoutDoc, 'pages'> & {
  items: LayoutItem[]
  pageId?: string
  /** The page's own sample (see `LayoutPageDoc.sample`). */
  sample?: string | null
}

/** The sheet for a page of a layout (the first page when `pageId` is unknown). */
export function layoutSheet(layout: LayoutDoc, pageId?: string | null): LayoutSheet {
  const { pages, ...rest } = layout
  const page = pages.find((p) => p.id === pageId) ?? pages[0]
  return { ...rest, items: page?.items ?? [], pageId: page?.id ?? '', sample: page?.sample ?? null }
}

/**
 * The sample a sheet is drawn for: its page's own sample while that sample still exists, otherwise
 * the iterated sample `iter`.
 */
export function sheetSample(
  samples: Record<string, unknown>,
  sheet: Pick<LayoutSheet, 'sample'>,
  iter: string,
): string {
  return sheet.sample && samples[sheet.sample] ? sheet.sample : iter
}

/**
 * The samples a page shows when every plot, overlay, table and label on it is fixed to a sample
 * (a comparison page), in item order; empty when some item follows the sample the page is drawn
 * for, or the page has none. Such a page is exported once, not once per sample, and `{sample}` on
 * it names the samples it shows.
 */
export function fixedPageSamples(
  samples: Record<string, unknown>,
  sheet: { items?: readonly LayoutItem[] },
): string[] {
  const data = (sheet.items ?? []).filter(
    (i) => i.kind === 'plot' || i.kind === 'overlay' || i.kind === 'table' || i.kind === 'label',
  )
  const ids: string[] = []
  for (const i of data) {
    const own =
      i.kind === 'overlay' ? i.series.map((s) => s.sample) : 'sample' in i ? [i.sample] : [null]
    for (const sid of own) {
      if (!sid || !samples[sid]) return []
      if (!ids.includes(sid)) ids.push(sid)
    }
  }
  return ids
}

/** Every page of a layout as sheets, in page order. */
export const layoutSheets = (layout: LayoutDoc): LayoutSheet[] =>
  layout.pages.map((p) => layoutSheet(layout, p.id))

export const PAGE_POINTS: Record<Exclude<PageSizeName, 'custom'>, [number, number]> = {
  a4: [595, 842],
  letter: [612, 792],
  '16:9': [540, 960],
}

/** Page width/height in points with orientation applied. */
export function pageDims(page: LayoutPage): { width: number; height: number } {
  if (page.size === 'custom') return { width: page.width, height: page.height }
  const [short, long] = PAGE_POINTS[page.size]
  return page.orientation === 'landscape'
    ? { width: long, height: short }
    : { width: short, height: long }
}

export const DEFAULT_LAYOUT_STYLE: LayoutStyle = {
  fontFamily: 'Helvetica, Arial, sans-serif',
  axisFont: 10,
  tickFont: 8,
  gateLabelFont: 8,
  dotSize: 2.5,
  pointShape: 'circle',
  colorMap: 'viridis',
  showGates: true,
  showGateLabels: true,
  ...DEFAULT_CONTOUR,
}

export function newLayout(id: string, name: string, groupId: string): LayoutDoc {
  const { width, height } = pageDims({
    size: 'a4',
    orientation: 'landscape',
    width: 0,
    height: 0,
  })
  return {
    id,
    name,
    groupId,
    page: { size: 'a4', orientation: 'landscape', width, height },
    style: { ...DEFAULT_LAYOUT_STYLE },
    pages: [{ id: `${id}-p1`, items: [] }],
  }
}

/** Settings of a run's Differential analysis panel (restored when the project is reopened). */
export interface DiffSettings {
  measure?: 'abundance' | 'state'
  /** Compare-by key, e.g. `tag:Condition`. */
  by?: string
  a?: string
  b?: string
  /** Pairing key, or 'none'. */
  pairBy?: string
  test?: 'parametric' | 'rank' | 'glmm' | 'limma'
  /** State markers tested (unset: the default set). */
  markers?: string[]
}

/**
 * The saved document. Everything here is persisted; ephemeral UI state lives in Jotai atoms.
 * Entities are addressed by UUIDv7 and referenced by id, never by index (CRDT-ready).
 */
export interface WorkspaceDoc {
  schemaVersion: 2
  id: string
  name: string
  rev: number
  samples: Record<string, SampleDoc>
  sampleOrder: string[]
  groups: Record<string, GroupDoc>
  groupOrder: string[]
  compensations: Record<string, CompDoc>
  compensationOrder: string[]
  /** Workspace-level transform per parameter name; sample overrides win. */
  transformDefaults: Record<string, TransformSpec>
  tables: Record<string, TableDoc>
  tableOrder: string[]
  /** Saved table column sets (unset in older documents). */
  tableTemplates?: Record<string, TableTemplate>
  /** Statistics charts and their order (unset in older documents). */
  charts?: Record<string, ChartDoc>
  chartOrder?: string[]
  /** Charts that went with a deleted table (layouts say "Chart's table was deleted"). */
  chartsOfDeletedTables?: string[]
  /** Saved layout pages (unset in older documents). */
  layoutTemplates?: Record<string, LayoutTemplate>
  layouts: Record<string, LayoutDoc>
  layoutOrder: string[]
  steps: Record<string, StepDoc>
  stepOrder: string[]
  /** Author written into exported PDFs; unset uses this browser's last-used name. */
  pdfAuthor?: string
  /** Gating presets saved or applied in this project; their bodies travel in project.json. */
  presetIds?: string[]
  /** Keyword (`kw:NAME`) and tag (`tag:NAME`) columns shown in the Workspace sample table. */
  wsColumns?: string[]
  /** Differential analysis settings per analysis step id (unset in older documents). */
  diffSettings?: Record<string, DiffSettings>
}

export function newGroup(id: string, name: string): GroupDoc {
  return { id, name, gates: {}, gateOrder: [], views: {}, tailored: {} }
}

export function newWorkspace(name = 'Untitled'): WorkspaceDoc {
  return {
    schemaVersion: 2,
    id: uuidv7(),
    name,
    rev: 0,
    samples: {},
    sampleOrder: [],
    groups: { [DEFAULT_GROUP_ID]: newGroup(DEFAULT_GROUP_ID, 'All samples') },
    groupOrder: [DEFAULT_GROUP_ID],
    compensations: {},
    compensationOrder: [],
    transformDefaults: {},
    tables: {},
    tableOrder: [],
    layouts: {},
    layoutOrder: [],
    steps: {},
    stepOrder: [],
  }
}
