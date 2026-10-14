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
  iter: string | null
  sample: SampleDoc | undefined
}

/** The layout and page being edited, the samples it iterates over, and the sample currently drawn. */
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
  const iter =
    (iterAtom && sampleIds.includes(iterAtom) ? iterAtom : null) ??
    (selSample && sampleIds.includes(selSample) ? selSample : null) ??
    sampleIds[0] ??
    null
  return {
    layout,
    doc: full,
    pageIndex,
    sampleIds,
    iter,
    sample: iter ? doc.samples[iter] : undefined,
  }
}
