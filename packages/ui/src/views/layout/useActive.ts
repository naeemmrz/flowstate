import {
  type LayoutDoc,
  type LayoutSheet,
  layoutSheet,
  type SampleDoc,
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
  const full = useMemo(
    () => (activeId && doc.layouts[activeId]) || doc.layouts[doc.layoutOrder[0] ?? ''] || null,
    [activeId, doc.layouts, doc.layoutOrder],
  )
  const layout = useMemo(() => (full ? layoutSheet(full, pageId) : null), [full, pageId])
  const pageIndex =
    full && layout
      ? Math.max(
          0,
          full.pages.findIndex((p) => p.id === layout.pageId),
        )
      : 0
  const sampleIds = useMemo(
    () => (full ? doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === full.groupId) : []),
    [full, doc.sampleOrder, doc.samples],
  )
  const pinned = layout?.sample && doc.samples[layout.sample] ? layout.sample : null
  const repeat =
    (iterAtom && sampleIds.includes(iterAtom) ? iterAtom : null) ??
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
