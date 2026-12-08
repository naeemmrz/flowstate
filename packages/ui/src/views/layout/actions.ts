import { stainMarker } from '@flowstate/plot-engine'
import {
  fixedPageSamples,
  type LayoutDoc,
  type LayoutItem,
  type LayoutPageDoc,
  type LayoutPlotItem,
  type LayoutSheet,
  layoutSheet,
  layoutSheets,
  newId,
  newLayout,
  pageDims,
  type SampleDoc,
  scopeGroups,
  useWorkspace,
  type WorkspaceDoc,
} from '@flowstate/state'
import { zipSync } from 'fflate'
import { getDefaultStore } from 'jotai'
import { copyImageOrSave } from '../../design-system/clipboard'
import {
  downloadBlob,
  ExportCancelled,
  exportPdf,
  exportPng,
  exportPngZip,
  exportSvg,
  type PageProblem,
  problemsHeading,
  problemText,
  type RenderEnv,
  safeName,
} from '../../export'
import { ensureLoaded } from '../../runtime'
import { toastAtom, viewAtom } from '../../shell/atoms'
import {
  activeLayoutAtom,
  activePageAtom,
  type ExportState,
  iterSampleAtom,
  layoutSelectionAtom,
  pdfAuthorAtom,
  pngAreaAtom,
  pngDpiAtom,
} from './atoms'
import {
  type Box,
  bounds,
  clampToPage,
  findFreeSlot,
  freeSlot,
  gridArrange,
  groupMin,
  MIN_SIZE,
  reorder,
  scaleBoxes,
  type ZMove,
} from './geometry'
import {
  cloneItems,
  DEFAULT_TILE,
  dimFor,
  fitTextItems,
  gridBlocks,
  gridUpItems,
  itemsFromTemplate,
  lineUpItems,
  pageForSample,
  pageInsertIndex,
  plotItemFor,
  plotItemsForSamples,
  samplesWithoutPage,
  tableMinHeight,
  tidyItems,
} from './items'
import { headerSubject, loadPatientHeader, withHeader, withSampleFooter } from './patientPdf'
import { DEFAULT_STRATEGY, excludeOutside, type StrategyOptions, strategyItems } from './strategy'

const dispatch = (...a: Parameters<ReturnType<typeof useWorkspace.getState>['dispatch']>) =>
  useWorkspace.getState().dispatch(...a)

/** Replace the items of the sheet's page. Text items grow to fit their text. */
export function setItems(layout: LayoutSheet, items: LayoutItem[], coalesce?: string) {
  const { doc } = useWorkspace.getState()
  const pageId = layout.pageId || doc.layouts[layout.id]?.pages[0]?.id || ''
  dispatch(
    {
      type: 'setLayoutItems',
      id: layout.id,
      pageId,
      items: fitTextItems(items, doc, layout),
    },
    coalesce,
  )
}

export function patchItem(
  layout: LayoutSheet,
  id: string,
  patch: Record<string, unknown>,
  coalesce?: string,
) {
  // Patch the page as it is now, not as the caller last rendered it: two quick edits (a number
  // field committing on blur, then a select) must not overwrite each other.
  const current = useWorkspace.getState().doc.layouts[layout.id]
  const sheet = current ? layoutSheet(current, layout.pageId) : layout
  const items = sheet.items.map((it) => (it.id === id ? ({ ...it, ...patch } as LayoutItem) : it))
  setItems(sheet, items, coalesce ?? `layout-item-${id}-${Object.keys(patch).join(',')}`)
}

/** Apply the same patch (or a per-item patch) to several items as one undo step. */
export function patchItems(
  layout: LayoutSheet,
  ids: string[],
  patch: Record<string, unknown> | ((it: LayoutItem) => Record<string, unknown> | null),
  coalesce?: string,
) {
  const current = useWorkspace.getState().doc.layouts[layout.id]
  const sheet = current ? layoutSheet(current, layout.pageId) : layout
  const set = new Set(ids)
  const items = sheet.items.map((it) => {
    if (!set.has(it.id)) return it
    const p = typeof patch === 'function' ? patch(it) : patch
    return p ? ({ ...it, ...p } as LayoutItem) : it
  })
  const keys = typeof patch === 'function' ? 'fn' : Object.keys(patch).join(',')
  setItems(sheet, items, coalesce ?? `layout-items-${ids.join(',')}-${keys}`)
}

const boxOf = (i: LayoutItem): Box => ({ x: i.x, y: i.y, w: i.w, h: i.h })

/**
 * Move and scale the selection so its bounding box becomes `to` (missing fields keep their value).
 * Items keep their arrangement; none gets smaller than the minimum size.
 */
export function setGroupBox(
  layout: LayoutSheet,
  ids: string[],
  to: Partial<Box>,
  coalesce?: string,
) {
  const current = useWorkspace.getState().doc.layouts[layout.id]
  const sheet = current ? layoutSheet(current, layout.pageId) : layout
  const sel = sheet.items.filter((i) => ids.includes(i.id))
  if (sel.length === 0) return
  const from = bounds(sel.map(boxOf))
  const { minW, minH } = groupMin(sel.map(boxOf), from)
  const target: Box = {
    x: to.x ?? from.x,
    y: to.y ?? from.y,
    w: Math.max(minW, to.w ?? from.w),
    h: Math.max(minH, to.h ?? from.h),
  }
  const next = scaleBoxes(Object.fromEntries(sel.map((i) => [i.id, boxOf(i)])), from, target)
  setItems(
    sheet,
    sheet.items.map((i) =>
      next[i.id] ? ({ ...i, ...next[i.id], placed: true } as LayoutItem) : i,
    ),
    coalesce ?? `layout-group-${ids.join(',')}`,
  )
}

/** Grow (or shrink) the selection by (dw, dh) points about its top-left corner. */
export function resizeSelection(layout: LayoutSheet, ids: string[], dw: number, dh: number) {
  const sel = layout.items.filter((i) => ids.includes(i.id))
  if (sel.length === 0) return
  const bb = bounds(sel.map(boxOf))
  setGroupBox(layout, ids, { w: bb.w + dw, h: bb.h + dh }, `layout-resize-${ids.join(',')}`)
}

export function addItem(layout: LayoutSheet, item: LayoutItem) {
  setItems(layout, [...layout.items, item])
}

const MARGIN = 36

/**
 * Whether the page is still arranged automatically: no plot or overlay on it was moved or resized
 * by hand since it was added or tidied. Only such a page is re-tiled when it is full.
 */
export function isAutoTiled(items: LayoutItem[]): boolean {
  const tiles = items.filter((i) => i.kind === 'plot' || i.kind === 'overlay')
  return tiles.length > 0 && !items.some((i) => i.placed)
}

/**
 * Add an item at the first free slot after the page's content. When the page is full and still
 * tiled automatically, a new plot or overlay re-tiles the plots and overlays into a grid below any
 * heading items, and a table or chart gets the foot of the page; on a page arranged by hand (or
 * with nothing to tile) the item cascades on top and nothing else moves. Returns the item's id.
 */
export function addItemAuto(layout: LayoutSheet, made: LayoutItem): string {
  const page = pageDims(layout.page)
  const slot = freeSlot(layout.items, made.w, made.h, page, MARGIN)
  if (slot) {
    addItem(layout, { ...made, ...slot } as LayoutItem)
    return made.id
  }
  if (!isAutoTiled(layout.items)) {
    addItem(layout, { ...made, ...findFreeSlot(layout.items, made.w, made.h, page, MARGIN) })
    return made.id
  }
  if (made.kind !== 'plot' && made.kind !== 'overlay') {
    // no room: re-tile the plots to leave the foot of the page (a third) for it
    const h = made.kind === 'table' ? Math.max(made.h, tableMinHeight(page)) : made.h
    const at = { x: MARGIN, y: Math.max(MARGIN, page.height - MARGIN - h), h }
    setItems(
      layout,
      tidyItems([...layout.items, { ...made, ...at } as LayoutItem], page, MARGIN, [made.id]),
    )
    return made.id
  }
  setItems(layout, tidyItems([...layout.items, made], page, MARGIN))
  return made.id
}

/**
 * Tidy the page: plots and overlays into a grid below the headings (one undo step). The page is
 * then arranged automatically again, so a full page re-tiles when more is added.
 */
export function arrangeItems(layout: LayoutSheet) {
  const tidy = tidyItems(layout.items, pageDims(layout.page), MARGIN)
  setItems(
    layout,
    tidy.map(({ placed: _, ...i }) => i as LayoutItem),
  )
}

/** The plots and overlays to arrange: the selected ones when there are two or more, else all of them. */
export function plotsToArrange(layout: LayoutSheet, selected: readonly string[]): string[] {
  const tiles = layout.items.filter((i) => i.kind === 'plot' || i.kind === 'overlay')
  const chosen = tiles.filter((i) => selected.includes(i.id))
  return (chosen.length >= 2 ? chosen : tiles).map((i) => i.id)
}

/** Line the plots up in one row or one column (one undo step). */
export function lineUpPlots(
  layout: LayoutSheet,
  selected: readonly string[],
  dir: 'row' | 'column',
) {
  setItems(
    layout,
    lineUpItems(layout.items, plotsToArrange(layout, selected), pageDims(layout.page), dir, MARGIN),
  )
}

/** Arrange the plots in a grid of `rows` x `cols` (one undo step). */
export function gridUpPlots(
  layout: LayoutSheet,
  selected: readonly string[],
  rows: number,
  cols: number,
) {
  setItems(
    layout,
    gridUpItems(
      layout.items,
      plotsToArrange(layout, selected),
      pageDims(layout.page),
      rows,
      cols,
      MARGIN,
    ),
  )
}

/**
 * Add the plots of a population and of its child populations (a 2x2 grid; padded with the
 * population on other axis pairs) and tidy the page. Returns the new item ids.
 */
export function addPlotGrid(
  layout: LayoutSheet,
  doc: WorkspaceDoc,
  sample: SampleDoc,
  population: string | null,
): string[] {
  const group = doc.groups[sample.groupId]
  const pops: (string | null)[] = [population]
  for (const id of group?.gateOrder ?? []) {
    const g = group?.gates[id]
    if (g && g.parent === population && pops.length < 4) pops.push(id)
  }
  const made: LayoutItem[] = pops.map((p) => ({
    ...plotItemFor(doc, sample, p, { x: 0, y: 0 }),
    ...DEFAULT_TILE,
  }))
  // fewer than four populations: fill the grid with the same population on the next axis pairs
  const axes = sample.params.filter((q) => q.kind !== 'time')
  for (let j = 1; made.length < 4 && axes.length >= 2; j++) {
    const x = axes[(2 * j) % axes.length]
    const y = axes[(2 * j + 1) % axes.length]
    if (!x || !y || x === y || j > 8) break
    made.push({
      ...plotItemFor(doc, sample, population, { x: 0, y: 0 }),
      ...DEFAULT_TILE,
      x_dim: dimFor(doc, sample.id, x),
      y_dim: dimFor(doc, sample.id, y),
      plotKind: 'density',
      xRange: null,
      yRange: null,
    } as LayoutItem)
  }
  placeTiles(layout, made)
  return made.map((m) => m.id)
}

/**
 * Add new plots to the page as one step. An empty or still auto-tiled page is tiled again with
 * them; a page arranged by hand keeps its items where they are and each new plot goes to the next
 * free slot.
 */
function placeTiles(layout: LayoutSheet, made: LayoutItem[]) {
  const page = pageDims(layout.page)
  if (layout.items.length === 0 || isAutoTiled(layout.items))
    // tiled in page order: the new tiles after the ones already there, in the order made
    setItems(
      layout,
      tidyItems(
        [
          ...layout.items,
          ...made.map((m, i) => ({ ...m, x: i, y: page.height * 4 }) as LayoutItem),
        ],
        page,
        MARGIN,
      ),
    )
  else {
    const placed: LayoutItem[] = [...layout.items]
    for (const m of made)
      placed.push({ ...m, ...findFreeSlot(placed, m.w, m.h, page, MARGIN) } as LayoutItem)
    setItems(layout, placed)
  }
}

/**
 * A comparison page (every plot fixed to a sample, still arranged automatically) with `made`, a
 * population across samples, added: one population per row, or per few rows when the samples are
 * many, so a row never mixes two populations. Null on other pages, or when the plots would be too
 * small (they are then tiled as usual).
 */
function comparisonGrid(layout: LayoutSheet, made: LayoutItem[]): LayoutItem[] | null {
  const tiles = layout.items.filter((i) => i.kind === 'plot' || i.kind === 'overlay')
  if (tiles.length > 0 && !isAutoTiled(layout.items)) return null
  if (tiles.some((t) => t.kind !== 'plot' || !t.sample)) return null
  // the plots already there, in reading order, in runs of one population on the same axes
  const ordered = [...tiles].sort(
    (a, b) => Math.round(a.y / 24) - Math.round(b.y / 24) || a.x - b.x,
  ) as LayoutPlotItem[]
  const keyOf = (p: LayoutPlotItem) =>
    JSON.stringify([p.population, p.x_dim.param, p.y_dim?.param ?? null, p.plotKind])
  const blocks: string[][] = []
  let last: string | null = null
  for (const p of ordered) {
    const k = keyOf(p)
    if (
      k !== last ||
      blocks.at(-1)?.some((id) => ordered.find((t) => t.id === id)?.sample === p.sample)
    )
      blocks.push([])
    blocks.at(-1)?.push(p.id)
    last = k
  }
  blocks.push(made.map((m) => m.id))
  return gridBlocks([...layout.items, ...made], blocks, pageDims(layout.page), MARGIN)
}

/**
 * One plot of a population per sample, side by side: each tile is bound to its own sample and
 * titled with its name. Returns the new item ids.
 */
export function addPlotsAcrossSamples(
  layout: LayoutSheet,
  doc: WorkspaceDoc,
  sampleIds: readonly string[],
  population: string | null,
): string[] {
  const made = plotItemsForSamples(doc, sampleIds, population)
  if (made.length === 0) return []
  const grid = comparisonGrid(layout, made)
  if (grid) setItems(layout, grid)
  else placeTiles(layout, made)
  return made.map((m) => m.id)
}

/** Save the page's items under a name (the same name replaces that template). */
export function saveLayoutTemplate(layout: LayoutSheet, name: string) {
  const { doc } = useWorkspace.getState()
  const same = Object.values(doc.layoutTemplates ?? {}).find((t) => t.name === name)
  const { width, height } = pageDims(layout.page)
  dispatch({
    type: 'saveLayoutTemplate',
    template: {
      id: same?.id ?? newId(),
      name,
      page: { width, height },
      items: structuredClone(layout.items),
    },
  })
}

/** Put a saved template on the page: Replace swaps the page's items, Append adds after them. */
export function applyLayoutTemplate(
  layout: LayoutSheet,
  templateId: string,
  mode: 'replace' | 'append',
): string[] {
  const tpl = useWorkspace.getState().doc.layoutTemplates?.[templateId]
  if (!tpl) return []
  const items = itemsFromTemplate(tpl, layout.items, pageDims(layout.page), mode, MARGIN)
  setItems(layout, mode === 'replace' ? items : [...layout.items, ...items])
  return items.map((i) => i.id)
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

/** Layout items copied with Ctrl+C: pasted on any page of any layout. Session only. */
let clip: { items: LayoutItem[]; page: string; pastes: Record<string, number> } | null = null

const clipListeners = new Set<() => void>()

export function copyItems(layout: LayoutSheet, ids: string[]): number {
  const items = layout.items.filter((i) => ids.includes(i.id))
  if (items.length > 0) {
    clip = { items: structuredClone(items), page: `${layout.id}/${layout.pageId}`, pastes: {} }
    for (const l of clipListeners) l()
  }
  return items.length
}

export const hasCopiedItems = () => (clip?.items.length ?? 0) > 0

/** Subscribe to copies (for `useSyncExternalStore`, so Paste buttons enable). */
export function subscribeClip(l: () => void): () => void {
  clipListeners.add(l)
  return () => {
    clipListeners.delete(l)
  }
}

/**
 * Paste the copied items with new ids, kept inside the page and in their arrangement. `at` puts
 * the copies' top-left there (right-click paste). Otherwise each paste steps 12 pt down and right
 * of the last, so copies never stack exactly; on another page the first paste keeps the place the
 * items had. Returns the new ids.
 */
export function pasteItems(layout: LayoutSheet, at?: { x: number; y: number }): string[] {
  if (!clip) return []
  const key = `${layout.id}/${layout.pageId}`
  const n = (clip.pastes[key] ?? 0) + 1
  clip.pastes[key] = n
  const page = pageDims(layout.page)
  const bb = bounds(clip.items.map(boxOf))
  const step = 12 * (key === clip.page ? n : n - 1)
  const dx = at ? at.x - bb.x : step
  const dy = at ? at.y - bb.y : step
  // Shift the group as a whole so it stays inside the page without losing its arrangement.
  const sx = Math.min(0, page.width - (bb.x + bb.w + dx))
  const sy = Math.min(0, page.height - (bb.y + bb.h + dy))
  const copies = clip.items.map((it) => {
    const moved = { ...structuredClone(it), id: newId(), x: it.x + dx + sx, y: it.y + dy + sy }
    return { ...moved, ...clampToPage(moved, page) } as LayoutItem
  })
  setItems(layout, [...layout.items, ...copies])
  return copies.map((c) => c.id)
}

export function nudgeItems(layout: LayoutSheet, ids: string[], dx: number, dy: number) {
  const items = layout.items.map((i) =>
    ids.includes(i.id) ? ({ ...i, x: i.x + dx, y: i.y + dy, placed: true } as LayoutItem) : i,
  )
  setItems(layout, items, `layout-nudge-${ids.join(',')}`)
}

export function moveItemsTo(layout: LayoutSheet, pos: Record<string, { x: number; y: number }>) {
  const items = layout.items.map((i) =>
    pos[i.id] ? ({ ...i, ...pos[i.id], placed: true } as LayoutItem) : i,
  )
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

/**
 * Add an empty page after `afterIndex` (default: at the end); returns its id. `sample` pins it to
 * that sample (a new page next to a pinned page shows the same sample).
 */
export function addPage(layout: LayoutDoc, afterIndex?: number, sample?: string | null): string {
  const page: LayoutPageDoc = sample
    ? { id: newId(), items: [], sample }
    : { id: newId(), items: [] }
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

/** Remove several pages as one undo step (at least one page is always kept). */
export function removePages(layout: LayoutDoc, pageIds: readonly string[]): string | null {
  const gone = new Set(pageIds)
  const keep = layout.pages.filter((p) => !gone.has(p.id))
  if (keep.length === 0 || keep.length === layout.pages.length) return null
  const first = layout.pages.findIndex((p) => gone.has(p.id))
  const key = `pages-remove-${newId()}`
  for (const id of gone) dispatch({ type: 'removeLayoutPage', id: layout.id, pageId: id }, key)
  return (keep[Math.min(first, keep.length - 1)] as LayoutPageDoc).id
}

/** Copy several pages, each right after itself, as one undo step; returns the copies' ids. */
export function duplicatePages(layout: LayoutDoc, pageIds: readonly string[]): string[] {
  const key = `pages-duplicate-${newId()}`
  const out: string[] = []
  // from the last page up, so earlier insert positions stay valid
  for (let i = layout.pages.length - 1; i >= 0; i--) {
    const src = layout.pages[i]
    if (!src || !pageIds.includes(src.id)) continue
    const page = clonePage(src)
    dispatch({ type: 'addLayoutPage', id: layout.id, page, index: i + 1 }, key)
    out.unshift(page.id)
  }
  return out
}

/**
 * Move several pages, keeping their order, so that they sit together at gap `at` (an index in the
 * current order, 0..pages.length), as one undo step.
 */
export function movePages(layout: LayoutDoc, pageIds: readonly string[], at: number) {
  const moving = layout.pages.filter((p) => pageIds.includes(p.id))
  if (moving.length === 0) return
  const rest = layout.pages.filter((p) => !pageIds.includes(p.id))
  const before = layout.pages.slice(0, at).filter((p) => !pageIds.includes(p.id)).length
  const order = [...rest.slice(0, before), ...moving, ...rest.slice(before)]
  const key = `pages-move-${newId()}`
  // placing each page at its final index, front to back, ends in exactly `order`
  const now = layout.pages.map((p) => p.id)
  order.forEach((p, i) => {
    if (now[i] === p.id) return
    dispatch({ type: 'moveLayoutPage', id: layout.id, pageId: p.id, to: i }, key)
    now.splice(now.indexOf(p.id), 1)
    now.splice(i, 0, p.id)
  })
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
  // plots fixed to another sample stay on it on every page: say so (their titles name it)
  const fixed = page.items.filter(
    (it) =>
      (it.kind === 'plot' || it.kind === 'table' || it.kind === 'label') &&
      !!it.sample &&
      it.sample !== from,
  ).length
  if (fixed > 0)
    getDefaultStore().set(toastAtom, {
      id: Date.now(),
      text: `${pages.length} pages added. ${fixed} item${fixed === 1 ? ' is' : 's are'} fixed to another sample and show${fixed === 1 ? 's' : ''} it on every page; their titles name the sample (Inspector › Sample to change)`,
    })
  return pages.map((p) => p.id)
}

/**
 * A copy of page `pageId` (showing `from`) pinned to `to`, placed among the pages of the other
 * samples in group order. Returns the new page id.
 */
export function addPageForSample(
  layout: LayoutDoc,
  pageId: string,
  from: string,
  to: string,
  sampleIds: string[],
): string | null {
  const i = layout.pages.findIndex((p) => p.id === pageId)
  const src = layout.pages[i]
  if (!src) return null
  const page = pageForSample(src, from, to)
  const index = pageInsertIndex(layout, to, sampleIds, i)
  dispatch({ type: 'addLayoutPage', id: layout.id, page, index })
  return page.id
}

/** Pin a page to one sample, or (null) let it repeat for every sample. */
export function setPageSample(layout: LayoutDoc, pageId: string, sample: string | null) {
  dispatch({ type: 'setLayoutPageSample', id: layout.id, pageId, sample })
}

/**
 * Add a gating strategy page for `sample` to `layout` (after page `after`; an empty page there is
 * filled instead), or to a new layout when there is none for the sample's group. `perSample` (the
 * group's samples) then gives every sample its own copy, as "Apply to all samples" does. Returns
 * the layout and page shown.
 */
export function addStrategyPage(
  sample: SampleDoc,
  opts: StrategyOptions,
  layout: LayoutDoc | null,
  after: string | null,
  perSample?: string[],
): { layoutId: string; pageId: string } | null {
  const { doc } = useWorkspace.getState()
  const group = doc.groups[sample.groupId]
  if (!group) return null
  // Titles name a parameter by its marker when it has one ("Helios" for the stain "Helios-PE-A"),
  // so "CD25+ CD127- → Helios/FoxP3 quadrants" fits above its plot.
  const marker = (param: string) => {
    const p = sample.params.find((q) => q.name === param)
    const stain = p?.stain?.trim()
    return stain ? stainMarker(stain) || stain : param
  }
  let layoutId: string
  let pageId: string
  // A layout covering the sample's group takes the page (other groups resolve its gates by path).
  if (!layout || !scopeGroups(doc, layout.groupId, layout.scope).includes(sample.groupId)) {
    // Named after the group, so it does not read as a copy of the "Gating strategy" button.
    const l = newLayout(newId(), `${group.name} strategy`, sample.groupId)
    const first = l.pages[0] as LayoutPageDoc
    first.items = strategyItems(group, pageDims(l.page), opts, marker)
    dispatch({ type: 'addLayout', layout: l })
    layoutId = l.id
    pageId = first.id
  } else {
    layoutId = layout.id
    const items = strategyItems(group, pageDims(layout.page), opts, marker)
    const i = layout.pages.findIndex((p) => p.id === after)
    const here = layout.pages[i]
    if (here && here.items.length === 0) {
      pageId = here.id
      setItems(layoutSheet(layout, here.id), items)
    } else {
      pageId = newId()
      dispatch({
        type: 'addLayoutPage',
        id: layout.id,
        page: { id: pageId, items },
        index: i < 0 ? layout.pages.length : i + 1,
      })
    }
  }
  const fresh = useWorkspace.getState().doc.layouts[layoutId]
  if (perSample && perSample.length > 1 && fresh)
    applyPageToAllSamples(fresh, pageId, perSample, sample.id)
  return { layoutId, pageId }
}

/**
 * "Show gating strategy in layout" from the gating view: a strategy page for the path down to
 * `pop` and everything below it, in the active layout of the sample's group (else the group's
 * first layout, else a new one), then switch to the layout editor on that page.
 */
export function showGatingStrategy(sampleId: string, pop: string | null) {
  const { doc } = useWorkspace.getState()
  const sample = doc.samples[sampleId]
  const group = sample && doc.groups[sample.groupId]
  if (!sample || !group) return
  const store = getDefaultStore()
  const activeId = store.get(activeLayoutAtom)
  const active = activeId ? doc.layouts[activeId] : undefined
  const layout =
    (active?.groupId === sample.groupId ? active : undefined) ??
    doc.layoutOrder.map((id) => doc.layouts[id]).find((l) => l?.groupId === sample.groupId) ??
    null
  const made = addStrategyPage(
    sample,
    { ...DEFAULT_STRATEGY, exclude: excludeOutside(group, pop) },
    layout,
    layout?.pages[layout.pages.length - 1]?.id ?? null,
  )
  if (!made) return
  store.set(activeLayoutAtom, made.layoutId)
  store.set(activePageAtom, made.pageId)
  store.set(iterSampleAtom, sampleId)
  store.set(layoutSelectionAtom, [])
  store.set(viewAtom, 'layout')
}

export type ExportKind = 'pdf' | 'svg' | 'png' | 'copy' | 'pdf-all' | 'png-all' | 'pdf-each'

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
  const prefs = getDefaultStore()
  const dpi = prefs.get(pngDpiAtom)
  const area = prefs.get(pngAreaAtom)
  // Density and dot layers inside PDF/SVG are drawn at no less than 300 ppi at the printed size.
  const rasterDpi = Math.max(300, dpi)
  const group = scopeGroups(env.doc, full.groupId, full.scope)
    .map((g) => env.doc.groups[g]?.name ?? '')
    .join(', ')
  const meta = (ids: string[]) => ({
    title: full.name,
    author: (useWorkspace.getState().doc.pdfAuthor ?? prefs.get(pdfAuthorAtom)).trim(),
    subject:
      ids.length === 1
        ? `${env.doc.samples[ids[0] as string]?.name ?? ''}${group ? ` · ${group}` : ''}`
        : `${ids.length} samples${group ? ` · ${group}` : ''}`,
  })
  const base = safeName(layout.name)
  const sampleName = (id: string) => safeName(env.doc.samples[id]?.name ?? id)
  // A page whose plots, overlays, tables and labels are each fixed to a sample (a comparison
  // page) does not show the sample it is drawn for: its file is not named after that one, and a
  // per-sample export puts it only with the samples it shows.
  const showsIter = (sheet: LayoutSheet) => fixedPageSamples(env.doc.samples, sheet).length === 0
  const forSample = (sheet: LayoutSheet, sid: string, onlyShown = false) => {
    const fixed = fixedPageSamples(env.doc.samples, sheet)
    return (
      (!sheet.sample || sheet.sample === sid || !env.doc.samples[sheet.sample]) &&
      (!onlyShown || fixed.length === 0 || fixed.includes(sid))
    )
  }
  // a page names its sample in a {sample} text, or in default plot titles when plots are fixed
  const namesSample = (sheet: LayoutSheet) =>
    sheet.items.some((i) => i.kind === 'text' && i.text.includes('{sample}'))
  const named = (id: string, sheets: LayoutSheet[]) =>
    sheets.some(showsIter) ? `${base}_${sampleName(id)}` : base
  // One page of a multi-page layout carries its page number, so pages do not overwrite each other.
  const pageNo = full.pages.findIndex((p) => p.id === layout.pageId)
  const one = (id: string) =>
    `${named(id, [layout])}${full.pages.length > 1 && pageNo >= 0 ? `_p${pageNo + 1}` : ''}`
  const set = (p: Partial<ExportState>) =>
    setState({ busy: true, label: '', done: 0, total: 1, error: null, ...p })
  // Pages that draw a note instead of a population (the sample's group lacks it).
  const problems: PageProblem[] = []
  // a one-page export numbers its problem with the page's place in the layout
  const pageProblems: PageProblem[] = []
  let copied = true
  let clipboardNote = ''
  try {
    set({ label: 'Rendering page' })
    const onProgress = (p: { done: number; total: number; label: string }) =>
      set({ label: p.label, done: p.done, total: p.total })
    if (kind === 'svg')
      downloadBlob(`${one(iter)}.svg`, await exportSvg(env, layout, iter, rasterDpi, pageProblems))
    else if (kind === 'png')
      downloadBlob(`${one(iter)}.png`, await exportPng(env, layout, iter, dpi, area, pageProblems))
    else if (kind === 'copy') {
      copied = await copyImageOrSave(await exportPng(env, layout, iter, dpi, area), {
        fileName: `${one(iter)}.png`,
        save: downloadBlob,
        notify: (text) => {
          clipboardNote = text
          prefs.set(toastAtom, { id: Date.now(), text })
        },
      })
    } else if (kind === 'pdf') {
      // This sample's pages: repeating ones, those pinned to it and comparison pages that show it,
      // not other samples' pages (all of them when none is this sample's)
      const own = layoutSheets(full).filter((s) => forSample(s, iter, true))
      const sheets = own.length > 0 ? own : layoutSheets(full).filter((s) => forSample(s, iter))
      downloadBlob(
        `${named(iter, sheets)}.pdf`,
        await exportPdf(env, sheets, [iter], {
          signal: controller.signal,
          onProgress,
          meta: meta([iter]),
          dpi: rasterDpi,
          problems,
        }),
      )
    } else if (kind === 'pdf-each') {
      // One PDF per sample in a zip, each page with a header block (sample, file, dates, QC, counts).
      const files: Record<string, Uint8Array> = {}
      const operator = meta([]).author
      for (const [n, sid] of sampleIds.entries()) {
        if (controller.signal.aborted) throw new ExportCancelled()
        set({
          label: `Sample ${n + 1} of ${sampleIds.length}: ${env.doc.samples[sid]?.name ?? sid}`,
          done: n,
          total: sampleIds.length,
        })
        // a sample no page shows (a layout of comparison pages of other samples) gets no file
        const sheets = layoutSheets(full).filter((s) => forSample(s, sid, true))
        if (sheets.length === 0) continue
        await ensureLoaded(sid)
        const head = await loadPatientHeader(env, sid, full.name, operator)
        let blob: Blob
        try {
          blob = await exportPdf(env, sheets, [sid], {
            signal: controller.signal,
            meta: { ...meta([sid]), subject: headerSubject(head) },
            dpi: rasterDpi,
            problems,
            skipEmpty: true,
            decorate: async (page) => withHeader(page, head),
          })
        } catch (e) {
          // every page of this sample was empty and skipped: no file for it, the others go on
          if (e instanceof Error && e.message === 'Nothing to export') continue
          throw e
        }
        const stem = `${base}_${sampleName(sid)}`
        let name = `${stem}.pdf`
        for (let k = 2; files[name]; k++) name = `${stem}_${k}.pdf`
        files[name] = new Uint8Array(await blob.arrayBuffer())
      }
      if (Object.keys(files).length === 0) throw new Error('Nothing to export')
      downloadBlob(
        `${base}_per_sample.zip`,
        new Blob([zipSync(files, { level: 0 }) as Uint8Array<ArrayBuffer>], {
          type: 'application/zip',
        }),
      )
    } else if (kind === 'pdf-all')
      downloadBlob(
        `${base}.pdf`,
        await exportPdf(env, layoutSheets(full), sampleIds, {
          signal: controller.signal,
          onProgress,
          meta: meta(sampleIds),
          dpi: rasterDpi,
          problems,
          skipEmpty: true,
          // pages of many samples in one file: a page that does not name its sample gets a footer
          decorate: async (page, sid, p) => {
            const sheet = layoutSheets(full)[p]
            return sampleIds.length > 1 && sheet && showsIter(sheet) && !namesSample(sheet)
              ? withSampleFooter(page, env.doc.samples[sid]?.name ?? sid)
              : page
          },
        }),
      )
    else
      downloadBlob(
        `${base}.zip`,
        await exportPngZip(env, layoutSheets(full), sampleIds, {
          signal: controller.signal,
          onProgress,
          dpi,
          area,
          problems,
          skipEmpty: true,
        }),
      )
    for (const p of pageProblems) problems.push({ ...p, page: Math.max(1, pageNo + 1) })
    setState({
      busy: false,
      label: kind === 'copy' ? (copied ? 'Copied to clipboard' : clipboardNote) : 'Export finished',
      done: 1,
      total: 1,
      error: null,
      ...(problems.length
        ? { problems: problems.map(problemText), problemsHeading: problemsHeading(problems) }
        : {}),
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
