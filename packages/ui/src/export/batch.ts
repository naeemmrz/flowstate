import { fixedPageSamples, type LayoutSheet, pageDims, sheetSample } from '@flowstate/state'
import { zipSync } from 'fflate'
import { ensureLoaded } from '../runtime'
import { cropSheet, type PngArea } from './crop'
import type { RenderEnv } from './data'
import { safeFileName } from './filename'
import { embedSvgFonts } from './fonts'
import { createPdf, type PdfMeta } from './pdf'
import { withPngDpi } from './png'
import { rawRasterizer } from './raster'
import { dedupeImages, type RenderedPage, renderPage } from './render'

export interface BatchProgress {
  done: number
  total: number
  label: string
}
export interface BatchOptions {
  onProgress?: (p: BatchProgress) => void
  signal?: AbortSignal
  /** Resolution of PNG pages and of the raster layers (density, dots) in PDF/SVG, in pixels per inch (default 300). */
  dpi?: number
  /** PNG pages: crop to the content (plus a margin) or keep the whole page (default). */
  area?: PngArea
  /** PDF document properties. */
  meta?: PdfMeta
  /** PDF: change each page before it is added (a header block for per-sample files). */
  decorate?: (page: RenderedPage, sampleId: string, pageIndex: number) => Promise<RenderedPage>
  /** Filled with the pages that could not draw a population (the sample's group lacks it). */
  problems?: PageProblem[]
  /** Leave out a repeating page with nothing of the sample to draw (a batch over samples). */
  skipEmpty?: boolean
}

/** A page drawn with a note instead of a population. */
export interface PageProblem {
  sample: string
  /** 1-based page number of the layout. */
  page: number
  missing: string[]
  /** A repeating page with nothing to draw for the sample: left out of the file. */
  skipped?: boolean
}

/** One line per problem page, for the export summary. */
export const problemText = (p: PageProblem) =>
  `${p.sample}, page ${p.page}${p.skipped ? ' (left out)' : ''}: ${p.missing.join('; ')}`

/** What the problem pages have in common, for the summary's heading ("5 pages: ..."). */
export function problemsHeading(problems: readonly PageProblem[]): string {
  const n = problems.length
  const lines = problems.flatMap((p) => p.missing)
  const noParam = lines.filter((l) => / has no parameter /.test(l)).length
  const what =
    noParam === lines.length
      ? 'samples without the plotted parameters'
      : noParam === 0
        ? 'samples without the plotted populations'
        : 'samples without the plotted parameters or populations'
  const left = problems.filter((p) => p.skipped).length
  return `${n} page${n === 1 ? '' : 's'}: ${what}${left ? `; ${left} left out` : ''}`
}

/** Default resolution of exported rasters (pixels per inch at the printed size). */
export const DEFAULT_DPI = 300
/** Largest PNG edge in pixels (the rasteriser's limit). */
const MAX_PNG_EDGE = 8000

/** A file-name part: safe characters, words joined with underscores. */
export const safeName = (s: string): string => safeFileName(s, 'page').replace(/ +/g, '_')

/** Render environment for files: raster layers drawn at `dpi` at the printed size (1 pt = 1/72 in). */
function forFile(env: RenderEnv, dpi = DEFAULT_DPI): RenderEnv {
  return { ...env, scale: Math.max(1, dpi) / 72 }
}

/** The dpi a page can be rasterised at whole (very large pages at high dpi are capped). */
function pageDpi(width: number, height: number, dpi: number): number {
  return Math.min(dpi, (MAX_PNG_EDGE / Math.max(width, height, 1)) * 72)
}

export class ExportCancelled extends Error {
  constructor() {
    super('Export cancelled')
  }
}

/** Sheets to render: one page, or every page of a layout in order. */
type Sheets = LayoutSheet | LayoutSheet[]
const asList = (s: Sheets): LayoutSheet[] => (Array.isArray(s) ? s : [s])

interface Rendered {
  sampleId: string
  /** 0-based page index within the layout. */
  pageIndex: number
  page: RenderedPage
}

/**
 * The (page, sample) pairs to export, in a stable order: sample by sample (in the order given),
 * each sample's pages in page order, a page pinned to a sample placed with that sample. Pages
 * pinned to a sample outside `sampleIds` come last, once each.
 */
export function exportOrder(
  samples: Record<string, unknown>,
  sheets: (Pick<LayoutSheet, 'sample'> & { items?: LayoutSheet['items'] })[],
  sampleIds: string[],
): { pageIndex: number; sampleId: string }[] {
  const pinnedTo = (s: Pick<LayoutSheet, 'sample'>) => sheetSample(samples, s, '')
  // a page whose items are all fixed to samples (a comparison page) goes once, in its place among
  // the pages of the first of its samples exported
  const fixed = sheets.map((s) => (pinnedTo(s) === '' ? fixedPageSamples(samples, s) : []))
  const done = new Set<number>()
  const out: { pageIndex: number; sampleId: string }[] = []
  for (const iter of sampleIds)
    for (const [p, sheet] of sheets.entries()) {
      const shows = fixed[p] as string[]
      if (shows.length > 0) {
        if (!done.has(p) && shows.includes(iter)) {
          done.add(p)
          out.push({ pageIndex: p, sampleId: iter })
        }
        continue
      }
      const pin = pinnedTo(sheet)
      if (pin === '' || pin === iter) out.push({ pageIndex: p, sampleId: pin || iter })
    }
  if (sampleIds.length > 0)
    for (const [p, sheet] of sheets.entries()) {
      const shows = fixed[p] as string[]
      const pin = shows.length > 0 ? (done.has(p) ? '' : (shows[0] as string)) : pinnedTo(sheet)
      if (pin !== '' && !sampleIds.includes(pin)) out.push({ pageIndex: p, sampleId: pin })
    }
  return out
}

/** Render the (page, sample) pairs of `exportOrder` one by one. */
async function* eachPage(
  env: RenderEnv,
  sheets: Sheets,
  sampleIds: string[],
  opts: BatchOptions,
  label: string,
  crop = false,
): AsyncGenerator<Rendered & { done: number; total: number; skip: boolean }> {
  const list = asList(sheets)
  const e = forFile(env, opts.dpi)
  const order = exportOrder(e.doc.samples, list, sampleIds)
  for (const [n, { pageIndex: p, sampleId: sid }] of order.entries()) {
    if (opts.signal?.aborted) throw new ExportCancelled()
    const sheet = crop ? cropSheet(list[p] as LayoutSheet) : (list[p] as LayoutSheet)
    await ensureLoaded(sid)
    const pageLabel = list.length > 1 ? ` (page ${p + 1})` : ''
    opts.onProgress?.({
      done: n,
      total: order.length,
      label: `${label}: ${e.doc.samples[sid]?.name ?? sid}${pageLabel}`,
    })
    const page = await renderPage(e, sheet, sid)
    // a repeating page drawn for several samples, with nothing of this one: left out of the file
    const skip = !!opts.skipEmpty && !!page.empty && sheetSample(e.doc.samples, sheet, '') === ''
    if (page.missing?.length)
      opts.problems?.push({
        sample: e.doc.samples[sid]?.name ?? sid,
        page: p + 1,
        missing: page.missing,
        ...(skip ? { skipped: true } : {}),
      })
    yield { sampleId: sid, pageIndex: p, page, done: n + 1, total: order.length, skip }
  }
}

/** Render every (page, sample) pair of `exportOrder`. */
async function pagesFor(
  env: RenderEnv,
  sheets: Sheets,
  sampleIds: string[],
  opts: BatchOptions,
  label: string,
  crop = false,
): Promise<Rendered[]> {
  const out: Rendered[] = []
  for await (const r of eachPage(env, sheets, sampleIds, opts, label, crop))
    if (!r.skip) out.push(r)
  return out
}

/**
 * The page SVG sized in points (`width="842pt"`, viewBox unchanged in points), so drawing programs
 * open it at the page size and its text at its point size.
 */
export function svgInPoints(svg: string): string {
  return svg.replace(/<svg\b[^>]*>/, (tag) =>
    tag.replace(/ width="([\d.]+)" height="([\d.]+)"/, ' width="$1pt" height="$2pt"'),
  )
}

/** A one-page export's problem (what its page could not draw), for the export summary. */
function noteProblems(
  env: RenderEnv,
  page: RenderedPage,
  sampleId: string,
  layout: LayoutSheet,
  problems: PageProblem[] | undefined,
) {
  if (!problems || !page.missing?.length) return
  const sid = sheetSample(env.doc.samples, layout, sampleId)
  problems.push({ sample: env.doc.samples[sid]?.name ?? sid, page: 1, missing: page.missing })
}

/** SVG file of a page: fonts embedded (subset), raster layers at `dpi`, identical rasters stored once. */
export async function exportSvg(
  env: RenderEnv,
  layout: LayoutSheet,
  sampleId: string,
  dpi = DEFAULT_DPI,
  problems?: PageProblem[],
): Promise<Blob> {
  const page = await renderPage(forFile(env, dpi), layout, sampleId)
  noteProblems(env, page, sampleId, layout, problems)
  return new Blob([svgInPoints(await embedSvgFonts(dedupeImages(page.svg)))], {
    type: 'image/svg+xml',
  })
}

/**
 * Rasterise a page at `dpi` (capped by the rasteriser's size limit) with the embedded fonts, and
 * record the resolution. The page's raster layers must have been drawn at (at least) that dpi.
 */
async function pagePng(env: RenderEnv, page: RenderedPage, dpi: number): Promise<Uint8Array> {
  const real = pageDpi(page.width, page.height, dpi)
  const svg = await embedSvgFonts(page.svg)
  const blob = await env.raster.svgToPng(svg, page.width, page.height, real / 72)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return withPngDpi(bytes, Math.round(real))
}

export async function exportPng(
  env: RenderEnv,
  layout: LayoutSheet,
  sampleId: string,
  dpi = DEFAULT_DPI,
  area: PngArea = 'page',
  problems?: PageProblem[],
): Promise<Blob> {
  if (area === 'content') layout = cropSheet(layout)
  const { width, height } = pageDims(layout.page)
  // Raster layers drawn at the page's own resolution: no upscaling when the page is rasterised.
  const at = pageDpi(width, height, dpi)
  const page = await renderPage(forFile(env, at), layout, sampleId)
  noteProblems(env, page, sampleId, layout, problems)
  return new Blob([(await pagePng(env, page, at)) as Uint8Array<ArrayBuffer>], {
    type: 'image/png',
  })
}

/**
 * One PDF page per sample and layout page: each sample's pages in order, samples in the order given.
 * Pages pinned to a sample appear once.
 */
export async function exportPdf(
  env: RenderEnv,
  layout: Sheets,
  sampleIds: string[],
  opts: BatchOptions = {},
): Promise<Blob> {
  // Each page goes into the file as soon as it is drawn, its raster layers as raw pixels.
  const raw = rawRasterizer(env.raster)
  try {
    const pdf = await createPdf(opts.meta)
    let total = 0
    let added = 0
    let lastSkipped: Rendered | null = null
    const add = async (r: Rendered) => {
      await pdf.add(opts.decorate ? await opts.decorate(r.page, r.sampleId, r.pageIndex) : r.page)
      added++
    }
    for await (const r of eachPage(
      { ...env, raster: raw.raster },
      layout,
      sampleIds,
      opts,
      'Rendering',
    )) {
      total = r.total
      if (r.skip) {
        lastSkipped = r
        continue
      }
      opts.onProgress?.({
        done: r.done - 1,
        total,
        label: `Adding to the PDF: page ${r.done} of ${total}`,
      })
      await add(r)
    }
    // a file of only left-out pages still opens: it shows why
    if (added === 0 && lastSkipped) await add(lastSkipped)
    const blob = pdf.finish()
    opts.onProgress?.({ done: total, total, label: 'Done' })
    return blob
  } finally {
    raw.release()
  }
}

/** A zip with one PNG per sample and layout page. */
export async function exportPngZip(
  env: RenderEnv,
  layout: Sheets,
  sampleIds: string[],
  opts: BatchOptions = {},
): Promise<Blob> {
  const pages = await pagesFor(env, layout, sampleIds, opts, 'Rendering', opts.area === 'content')
  const files: Record<string, Uint8Array> = {}
  const sheets = asList(layout)
  const multi = sheets.length > 1
  for (const [i, { sampleId, pageIndex, page }] of pages.entries()) {
    if (opts.signal?.aborted) throw new ExportCancelled()
    opts.onProgress?.({ done: i, total: pages.length, label: `Encoding PNG ${i + 1}` })
    const png = await pagePng(env, page, opts.dpi ?? DEFAULT_DPI)
    // a comparison page shows several samples, none of them the one it was drawn for: it takes the
    // layout's name, not a sample's
    const sheet = sheets[pageIndex]
    const compares = !!sheet && fixedPageSamples(env.doc.samples, sheet).length > 0
    const who = compares ? sheet.name : (env.doc.samples[sampleId]?.name ?? sampleId)
    const stem = `${safeName(who)}${multi ? `_p${pageIndex + 1}` : ''}`
    let name = `${stem}.png`
    for (let k = 2; files[name]; k++) name = `${stem}_${k}.png`
    files[name] = png
  }
  opts.onProgress?.({ done: pages.length, total: pages.length, label: 'Done' })
  return new Blob([zipSync(files, { level: 0 }) as Uint8Array<ArrayBuffer>], {
    type: 'application/zip',
  })
}

export async function copyPngToClipboard(blob: Blob): Promise<void> {
  if (!('clipboard' in navigator) || typeof ClipboardItem === 'undefined') {
    throw new Error('This browser cannot copy images to the clipboard')
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}
