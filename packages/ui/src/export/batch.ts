import { type LayoutSheet, sheetSample } from '@flowstate/state'
import { zipSync } from 'fflate'
import { ensureLoaded } from '../runtime'
import type { RenderEnv } from './data'
import { type PdfMeta, pagesToPdf } from './pdf'
import { withPngDpi } from './png'
import { type RenderedPage, renderPage } from './render'

export interface BatchProgress {
  done: number
  total: number
  label: string
}
export interface BatchOptions {
  onProgress?: (p: BatchProgress) => void
  signal?: AbortSignal
  /** PNG resolution in pixels per inch (default 216, i.e. 3 px per point). */
  dpi?: number
  /** PDF document properties. */
  meta?: PdfMeta
}

const FILE_SCALE = 3
const PNG_SCALE = 3

export const safeName = (s: string): string => s.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'page'

function forFile(env: RenderEnv, scale = FILE_SCALE): RenderEnv {
  return { ...env, scale }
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
 * Render every page for every sample: sample by sample, each sample's pages in page order. A page
 * pinned to one sample is drawn once (in the first pass), for its own sample.
 */
async function pagesFor(
  env: RenderEnv,
  sheets: Sheets,
  sampleIds: string[],
  opts: BatchOptions,
  label: string,
): Promise<Rendered[]> {
  const list = asList(sheets)
  const out: Rendered[] = []
  const e = forFile(env)
  const pinned = (s: LayoutSheet) => sheetSample(e.doc.samples, s, '') !== ''
  const nPinned = list.filter(pinned).length
  const total = sampleIds.length > 0 ? nPinned + sampleIds.length * (list.length - nPinned) : 0
  for (const [k, iter] of sampleIds.entries()) {
    for (const [p, sheet] of list.entries()) {
      if (k > 0 && pinned(sheet)) continue
      if (opts.signal?.aborted) throw new ExportCancelled()
      const sid = sheetSample(e.doc.samples, sheet, iter)
      await ensureLoaded(sid)
      const pageLabel = list.length > 1 ? ` (page ${p + 1})` : ''
      opts.onProgress?.({
        done: out.length,
        total,
        label: `${label}: ${e.doc.samples[sid]?.name ?? sid}${pageLabel}`,
      })
      out.push({ sampleId: sid, pageIndex: p, page: await renderPage(e, sheet, sid) })
    }
  }
  return out
}

export async function exportSvg(
  env: RenderEnv,
  layout: LayoutSheet,
  sampleId: string,
): Promise<Blob> {
  const page = await renderPage(forFile(env), layout, sampleId)
  return new Blob([page.svg], { type: 'image/svg+xml' })
}

/** Rasterise a page at `dpi` (capped by the rasteriser's size limit) and record the resolution. */
async function pagePng(env: RenderEnv, page: RenderedPage, dpi?: number): Promise<Uint8Array> {
  const scale = dpi ? dpi / 72 : PNG_SCALE
  const blob = await env.raster.svgToPng(page.svg, page.width, page.height, scale)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  // The rasteriser may cap very large pages; the stored resolution follows the real pixel size.
  const real = Math.min(scale, 8000 / Math.max(page.width, page.height)) * 72
  return withPngDpi(bytes, Math.round(real))
}

export async function exportPng(
  env: RenderEnv,
  layout: LayoutSheet,
  sampleId: string,
  dpi?: number,
): Promise<Blob> {
  const page = await renderPage(forFile(env), layout, sampleId)
  return new Blob([(await pagePng(env, page, dpi)) as Uint8Array<ArrayBuffer>], {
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
  const pages = await pagesFor(env, layout, sampleIds, opts, 'Rendering')
  opts.onProgress?.({ done: 0, total: pages.length, label: 'Building PDF' })
  const blob = await pagesToPdf(
    pages.map((p) => p.page),
    (done) => opts.onProgress?.({ done, total: pages.length, label: 'Building PDF' }),
    opts.meta,
  )
  opts.onProgress?.({ done: pages.length, total: pages.length, label: 'Done' })
  return blob
}

/** A zip with one PNG per sample and layout page. */
export async function exportPngZip(
  env: RenderEnv,
  layout: Sheets,
  sampleIds: string[],
  opts: BatchOptions = {},
): Promise<Blob> {
  const pages = await pagesFor(env, layout, sampleIds, opts, 'Rendering')
  const files: Record<string, Uint8Array> = {}
  const multi = asList(layout).length > 1
  for (const [i, { sampleId, pageIndex, page }] of pages.entries()) {
    if (opts.signal?.aborted) throw new ExportCancelled()
    opts.onProgress?.({ done: i, total: pages.length, label: `Encoding PNG ${i + 1}` })
    const png = await pagePng(env, page, opts.dpi)
    const stem = `${safeName(env.doc.samples[sampleId]?.name ?? sampleId)}${multi ? `_p${pageIndex + 1}` : ''}`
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
