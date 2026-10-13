import { type LayoutDoc, type LayoutItem, newId, newLayout, useWorkspace } from '@flowstate/state'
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
import { cloneItems } from './items'

const dispatch = (...a: Parameters<ReturnType<typeof useWorkspace.getState>['dispatch']>) =>
  useWorkspace.getState().dispatch(...a)

export function setItems(layout: LayoutDoc, items: LayoutItem[], coalesce?: string) {
  dispatch({ type: 'updateLayout', id: layout.id, patch: { items } }, coalesce)
}

export function patchItem(
  layout: LayoutDoc,
  id: string,
  patch: Record<string, unknown>,
  coalesce?: string,
) {
  const items = layout.items.map((it) => (it.id === id ? ({ ...it, ...patch } as LayoutItem) : it))
  setItems(layout, items, coalesce ?? `layout-item-${id}-${Object.keys(patch).join(',')}`)
}

export function addItem(layout: LayoutDoc, item: LayoutItem) {
  setItems(layout, [...layout.items, item])
}

export function removeItems(layout: LayoutDoc, ids: string[]) {
  setItems(
    layout,
    layout.items.filter((i) => !ids.includes(i.id)),
  )
}

export function duplicateItems(layout: LayoutDoc, ids: string[]): string[] {
  const src = layout.items.filter((i) => ids.includes(i.id))
  const copies = cloneItems(src)
  setItems(layout, [...layout.items, ...copies])
  return copies.map((c) => c.id)
}

export function nudgeItems(layout: LayoutDoc, ids: string[], dx: number, dy: number) {
  const items = layout.items.map((i) =>
    ids.includes(i.id) ? ({ ...i, x: i.x + dx, y: i.y + dy } as LayoutItem) : i,
  )
  setItems(layout, items, `layout-nudge-${ids.join(',')}`)
}

export function moveItemsTo(layout: LayoutDoc, pos: Record<string, { x: number; y: number }>) {
  const items = layout.items.map((i) => (pos[i.id] ? ({ ...i, ...pos[i.id] } as LayoutItem) : i))
  setItems(layout, items)
}

export function zOrder(layout: LayoutDoc, ids: string[], move: ZMove) {
  setItems(layout, reorder(layout.items, ids, move))
}

export function createLayout(name: string, groupId: string): LayoutDoc {
  const l = newLayout(newId(), name, groupId)
  dispatch({ type: 'addLayout', layout: l })
  return l
}

export function duplicateLayout(layout: LayoutDoc): LayoutDoc {
  const copy: LayoutDoc = {
    ...structuredClone(layout),
    id: newId(),
    name: `${layout.name} copy`,
    items: layout.items.map((i) => ({ ...structuredClone(i), id: newId() })),
  }
  dispatch({ type: 'addLayout', layout: copy })
  return copy
}

export type ExportKind = 'pdf' | 'svg' | 'png' | 'copy' | 'pdf-all' | 'png-all'

let controller: AbortController | null = null
export const cancelExport = () => controller?.abort()

/** Run one export with progress; errors land in the state instead of throwing into the UI. */
export async function runExport(
  kind: ExportKind,
  env: RenderEnv,
  layout: LayoutDoc,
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
        await exportPdf(env, layout, [iter], { signal: controller.signal, onProgress }),
      )
    else if (kind === 'pdf-all')
      downloadBlob(
        `${base}.pdf`,
        await exportPdf(env, layout, sampleIds, { signal: controller.signal, onProgress }),
      )
    else
      downloadBlob(
        `${base}.zip`,
        await exportPngZip(env, layout, sampleIds, { signal: controller.signal, onProgress }),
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
