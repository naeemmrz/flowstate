import type { LayoutDoc } from '@flowstate/state'
import { zipSync } from 'fflate'
import { ensureLoaded } from '../runtime'
import type { RenderEnv } from './data'
import { pagesToPdf } from './pdf'
import { type RenderedPage, renderPage } from './render'

export interface BatchProgress {
  done: number
  total: number
  label: string
}
export interface BatchOptions {
  onProgress?: (p: BatchProgress) => void
  signal?: AbortSignal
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

async function pagesFor(
  env: RenderEnv,
  layout: LayoutDoc,
  sampleIds: string[],
  opts: BatchOptions,
  label: string,
): Promise<{ sampleId: string; page: RenderedPage }[]> {
  const out: { sampleId: string; page: RenderedPage }[] = []
  const e = forFile(env)
  for (const [i, sid] of sampleIds.entries()) {
    if (opts.signal?.aborted) throw new ExportCancelled()
    opts.onProgress?.({
      done: i,
      total: sampleIds.length,
      label: `${label}: ${e.doc.samples[sid]?.name ?? sid}`,
    })
    await ensureLoaded(sid)
    out.push({ sampleId: sid, page: await renderPage(e, layout, sid) })
  }
  return out
}

export async function exportSvg(
  env: RenderEnv,
  layout: LayoutDoc,
  sampleId: string,
): Promise<Blob> {
  const page = await renderPage(forFile(env), layout, sampleId)
  return new Blob([page.svg], { type: 'image/svg+xml' })
}

export async function exportPng(
  env: RenderEnv,
  layout: LayoutDoc,
  sampleId: string,
): Promise<Blob> {
  const page = await renderPage(forFile(env), layout, sampleId)
  return env.raster.svgToPng(page.svg, page.width, page.height, PNG_SCALE)
}

/** One PDF page per sample, in the order given. */
export async function exportPdf(
  env: RenderEnv,
  layout: LayoutDoc,
  sampleIds: string[],
  opts: BatchOptions = {},
): Promise<Blob> {
  const pages = await pagesFor(env, layout, sampleIds, opts, 'Rendering')
  opts.onProgress?.({ done: 0, total: pages.length, label: 'Building PDF' })
  const blob = await pagesToPdf(
    pages.map((p) => p.page),
    (done) => opts.onProgress?.({ done, total: pages.length, label: 'Building PDF' }),
  )
  opts.onProgress?.({ done: pages.length, total: pages.length, label: 'Done' })
  return blob
}

/** A zip with one PNG per sample. */
export async function exportPngZip(
  env: RenderEnv,
  layout: LayoutDoc,
  sampleIds: string[],
  opts: BatchOptions = {},
): Promise<Blob> {
  const pages = await pagesFor(env, layout, sampleIds, opts, 'Rendering')
  const files: Record<string, Uint8Array> = {}
  for (const [i, { sampleId, page }] of pages.entries()) {
    if (opts.signal?.aborted) throw new ExportCancelled()
    opts.onProgress?.({ done: i, total: pages.length, label: `Encoding PNG ${i + 1}` })
    const png = await env.raster.svgToPng(page.svg, page.width, page.height, PNG_SCALE)
    let name = `${safeName(env.doc.samples[sampleId]?.name ?? sampleId)}.png`
    for (let k = 2; files[name]; k++)
      name = `${safeName(env.doc.samples[sampleId]?.name ?? sampleId)}_${k}.png`
    files[name] = new Uint8Array(await png.arrayBuffer())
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
