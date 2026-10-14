import {
  type LayoutDoc,
  type LayoutItem,
  type LayoutPageDoc,
  type LayoutSheet,
  layoutSheets,
  newId,
  newLayout,
  useWorkspace,
} from '@flowstate/state'
import {
  copyPngToClipboard,
  downloadBlob,
  ExportCancelled,
  exportPdf,
  exportPng,
  exportPngZip,
  exportSvg,
  type RenderEnv,
  safeName,
} from '../../export'
import type { ExportState } from './atoms'
import { reorder, type ZMove } from './geometry'
import { cloneItems, pageForSample, samplesWithoutPage } from './items'

const dispatch = (...a: Parameters<ReturnType<typeof useWorkspace.getState>['dispatch']>) =>
  useWorkspace.getState().dispatch(...a)

/** Replace the items of the sheet's page. */
export function setItems(layout: LayoutSheet, items: LayoutItem[], coalesce?: string) {
  const pageId = layout.pageId || useWorkspace.getState().doc.layouts[layout.id]?.pages[0]?.id || ''
  dispatch({ type: 'setLayoutItems', id: layout.id, pageId, items }, coalesce)
}

export function patchItem(
  layout: LayoutSheet,
  id: string,
  patch: Record<string, unknown>,
  coalesce?: string,
) {
  const items = layout.items.map((it) => (it.id === id ? ({ ...it, ...patch } as LayoutItem) : it))
  setItems(layout, items, coalesce ?? `layout-item-${id}-${Object.keys(patch).join(',')}`)
}

export function addItem(layout: LayoutSheet, item: LayoutItem) {
  setItems(layout, [...layout.items, item])
}

export function removeItems(layout: LayoutSheet, ids: string[]) {
  setItems(
    layout,
    layout.items.filter((i) => !ids.includes(i.id)),
  )
}

export function duplicateItems(layout: LayoutSheet, ids: string[]): string[] {
  const src = layout.items.filter((i) => ids.includes(i.id))
  const copies = cloneItems(src)
  setItems(layout, [...layout.items, ...copies])
  return copies.map((c) => c.id)
}

export function nudgeItems(layout: LayoutSheet, ids: string[], dx: number, dy: number) {
  const items = layout.items.map((i) =>
    ids.includes(i.id) ? ({ ...i, x: i.x + dx, y: i.y + dy } as LayoutItem) : i,
  )
  setItems(layout, items, `layout-nudge-${ids.join(',')}`)
}

export function moveItemsTo(layout: LayoutSheet, pos: Record<string, { x: number; y: number }>) {
  const items = layout.items.map((i) => (pos[i.id] ? ({ ...i, ...pos[i.id] } as LayoutItem) : i))
  setItems(layout, items)
}

export function zOrder(layout: LayoutSheet, ids: string[], move: ZMove) {
  setItems(layout, reorder(layout.items, ids, move))
}

export function createLayout(name: string, groupId: string): LayoutDoc {
  const l = newLayout(newId(), name, groupId)
  dispatch({ type: 'addLayout', layout: l })
  return l
}

const clonePage = (p: LayoutPageDoc): LayoutPageDoc => ({
  ...p,
  id: newId(),
  items: p.items.map((i) => ({ ...structuredClone(i), id: newId() })),
})

export function duplicateLayout(layout: LayoutDoc): LayoutDoc {
  const copy: LayoutDoc = {
    ...structuredClone(layout),
    id: newId(),
    name: `${layout.name} copy`,
    pages: layout.pages.map(clonePage),
  }
  dispatch({ type: 'addLayout', layout: copy })
  return copy
}

/** Add an empty page after `afterIndex` (default: at the end); returns its id. */
export function addPage(layout: LayoutDoc, afterIndex?: number): string {
  const page: LayoutPageDoc = { id: newId(), items: [] }
  dispatch({
    type: 'addLayoutPage',
    id: layout.id,
    page,
    index: afterIndex === undefined ? layout.pages.length : afterIndex + 1,
  })
  return page.id
}

/** Copy a page (new item ids) right after it; returns the copy's id. */
export function duplicatePage(layout: LayoutDoc, pageId: string): string | null {
  const i = layout.pages.findIndex((p) => p.id === pageId)
  const src = layout.pages[i]
  if (!src) return null
  const page = clonePage(src)
  dispatch({ type: 'addLayoutPage', id: layout.id, page, index: i + 1 })
  return page.id
}

/** Remove a page (the last remaining page is kept); returns the id of the page to show next. */
export function removePage(layout: LayoutDoc, pageId: string): string | null {
  if (layout.pages.length <= 1) return null
  const i = layout.pages.findIndex((p) => p.id === pageId)
  if (i < 0) return null
  dispatch({ type: 'removeLayoutPage', id: layout.id, pageId })
  const rest = layout.pages.filter((p) => p.id !== pageId)
  return (rest[Math.min(i, rest.length - 1)] as LayoutPageDoc).id
}

export function movePage(layout: LayoutDoc, pageId: string, to: number) {
  dispatch({ type: 'moveLayoutPage', id: layout.id, pageId, to })
}

/**
 * "Apply to all samples": pin the page to the sample it shows (`iter` for a repeating page) and
 * insert a copy pinned to each other sample of the group that has no page yet, right after it, as
 * one undo step. Returns the new page ids.
 */
export function applyPageToAllSamples(
  layout: LayoutDoc,
  pageId: string,
  sampleIds: string[],
  iter: string,
): string[] {
  const { samples } = useWorkspace.getState().doc
  const page = layout.pages.find((p) => p.id === pageId)
  const todo = samplesWithoutPage(layout, pageId, sampleIds, iter, samples)
  if (!page || todo.length === 0) return []
  const from = page.sample && samples[page.sample] ? page.sample : iter
  const pages = todo.map((sid) => pageForSample(page, from, sid))
  dispatch({ type: 'applyLayoutPageToSamples', id: layout.id, pageId, sample: from, pages })
  return pages.map((p) => p.id)
}

/** Pin a page to one sample, or (null) let it repeat for every sample. */
export function setPageSample(layout: LayoutDoc, pageId: string, sample: string | null) {
  dispatch({ type: 'setLayoutPageSample', id: layout.id, pageId, sample })
}

export type ExportKind = 'pdf' | 'svg' | 'png' | 'copy' | 'pdf-all' | 'png-all'

let controller: AbortController | null = null
export const cancelExport = () => controller?.abort()

/** Run one export with progress; errors land in the state instead of throwing into the UI. */
export async function runExport(
  kind: ExportKind,
  env: RenderEnv,
  layout: LayoutSheet,
  full: LayoutDoc,
  iter: string,
  sampleIds: string[],
  setState: (s: ExportState) => void,
): Promise<void> {
  controller = new AbortController()
  const base = safeName(layout.name)
  const sampleName = (id: string) => safeName(env.doc.samples[id]?.name ?? id)
  const set = (p: Partial<ExportState>) =>
    setState({ busy: true, label: '', done: 0, total: 1, error: null, ...p })
  try {
    set({ label: 'Rendering page' })
    const onProgress = (p: { done: number; total: number; label: string }) =>
      set({ label: p.label, done: p.done, total: p.total })
    if (kind === 'svg')
      downloadBlob(`${base}_${sampleName(iter)}.svg`, await exportSvg(env, layout, iter))
    else if (kind === 'png')
      downloadBlob(`${base}_${sampleName(iter)}.png`, await exportPng(env, layout, iter))
    else if (kind === 'copy') await copyPngToClipboard(await exportPng(env, layout, iter))
    else if (kind === 'pdf')
      downloadBlob(
        `${base}_${sampleName(iter)}.pdf`,
        await exportPdf(env, layoutSheets(full), [iter], { signal: controller.signal, onProgress }),
      )
    else if (kind === 'pdf-all')
      downloadBlob(
        `${base}.pdf`,
        await exportPdf(env, layoutSheets(full), sampleIds, {
          signal: controller.signal,
          onProgress,
        }),
      )
    else
      downloadBlob(
        `${base}.zip`,
        await exportPngZip(env, layoutSheets(full), sampleIds, {
          signal: controller.signal,
          onProgress,
        }),
      )
    setState({
      busy: false,
      label: kind === 'copy' ? 'Copied to clipboard' : 'Export finished',
      done: 1,
      total: 1,
      error: null,
    })
  } catch (e) {
    setState({
      busy: false,
      label: '',
      done: 0,
      total: 0,
      error:
        e instanceof ExportCancelled
          ? 'Export cancelled'
          : e instanceof Error
            ? e.message
            : String(e),
    })
  } finally {
    controller = null
  }
}
