import { type LayoutDoc, type SampleDoc, useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useMemo } from 'react'
import { selectedSampleAtom } from '../../shell/atoms'
import { activeLayoutAtom, iterSampleAtom } from './atoms'

export interface Active {
  layout: LayoutDoc | null
  sampleIds: string[]
  iter: string | null
  sample: SampleDoc | undefined
}

/** The layout being edited, the samples it iterates over, and the sample currently drawn. */
export function useActive(): Active {
  const doc = useWorkspace((s) => s.doc)
  const activeId = useAtomValue(activeLayoutAtom)
  const iterAtom = useAtomValue(iterSampleAtom)
  const selSample = useAtomValue(selectedSampleAtom)
  const layout = useMemo(
    () => (activeId && doc.layouts[activeId]) || doc.layouts[doc.layoutOrder[0] ?? ''] || null,
    [activeId, doc.layouts, doc.layoutOrder],
  )
  const sampleIds = useMemo(
    () =>
      layout ? doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === layout.groupId) : [],
    [layout, doc.sampleOrder, doc.samples],
  )
  const iter =
    (iterAtom && sampleIds.includes(iterAtom) ? iterAtom : null) ??
    (selSample && sampleIds.includes(selSample) ? selSample : null) ??
    sampleIds[0] ??
    null
  return { layout, sampleIds, iter, sample: iter ? doc.samples[iter] : undefined }
}
