import {
  type LayoutDoc,
  type LayoutSheet,
  layoutSheet,
  type SampleDoc,
  scopeSamples,
  useWorkspace,
} from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useMemo } from 'react'
import { selectedSampleAtom } from '../../shell/atoms'
import { activeLayoutAtom, activePageAtom, iterSampleAtom } from './atoms'

export interface Active {
  /** The page being edited, shaped as a single-page layout. */
  layout: LayoutSheet | null
  /** The whole (multi-page) layout. */
  doc: LayoutDoc | null
  pageIndex: number
  sampleIds: string[]
  /** The sample the current page is pinned to (null when it repeats for every sample). */
  pinned: string | null
  /** The sample pages that repeat for every sample are drawn for (the toolbar's choice). */
  repeat: string | null
  /** The sample the current page is drawn for. */
  iter: string | null
  sample: SampleDoc | undefined
}

/**
 * The layout and page being edited, the samples it iterates over, and the sample currently drawn
 * (the page's own sample when it is pinned to one).
 */
export function useActive(): Active {
  const doc = useWorkspace((s) => s.doc)
  const activeId = useAtomValue(activeLayoutAtom)
  const pageId = useAtomValue(activePageAtom)
  const iterAtom = useAtomValue(iterSampleAtom)
  const selSample = useAtomValue(selectedSampleAtom)
  // With no layout chosen yet, the first one covering the sample selected in Gating.
  const full = useMemo(() => {
    if (activeId && doc.layouts[activeId]) return doc.layouts[activeId]
    const all = doc.layoutOrder.flatMap((id) => (doc.layouts[id] ? [doc.layouts[id]] : []))
    const covers = (l: LayoutDoc) =>
      !!selSample && scopeSamples(doc, l.groupId, l.scope).includes(selSample)
    return all.find(covers) ?? all[0] ?? null
  }, [activeId, doc, selSample])
  const layout = useMemo(() => (full ? layoutSheet(full, pageId) : null), [full, pageId])
  const pageIndex =
    full && layout
      ? Math.max(
          0,
          full.pages.findIndex((p) => p.id === layout.pageId),
        )
      : 0
  // Every sample of the groups the layout covers, group by group.
  const sampleIds = useMemo(
    () => (full ? scopeSamples(doc, full.groupId, full.scope) : []),
    [full, doc],
  )
  const pinned = layout?.sample && doc.samples[layout.sample] ? layout.sample : null
  // A page whose plots are fixed to samples opens on the one most of them show (not the project's
  // first file, which may be a compensation control the page never shows).
  const fixedOn = useMemo(() => {
    const n = new Map<string, number>()
    for (const it of layout?.items ?? [])
      if (it.kind === 'plot' && it.sample && sampleIds.includes(it.sample))
        n.set(it.sample, (n.get(it.sample) ?? 0) + 1)
    let best: string | null = null
    for (const [id, k] of n) if (best === null || k > (n.get(best) ?? 0)) best = id
    return best
  }, [layout, sampleIds])
  const repeat =
    (iterAtom && sampleIds.includes(iterAtom) ? iterAtom : null) ??
    fixedOn ??
    (selSample && sampleIds.includes(selSample) ? selSample : null) ??
    sampleIds[0] ??
    null
  const iter = pinned ?? repeat
  return {
    layout,
    doc: full,
    pageIndex,
    sampleIds,
    pinned,
    repeat,
    iter,
    sample: iter ? doc.samples[iter] : undefined,
  }
}
