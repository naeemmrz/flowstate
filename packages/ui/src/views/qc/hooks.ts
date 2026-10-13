import { useWorkspace } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { selectedSampleAtom } from '../../shell/atoms'
import { looksLikeCytof } from './qcLib'
import { type QcTab, qcTabAtom } from './state'

/** The effective tab: the user's choice, else CyTOF for mass-cytometry samples. */
export function useQcTab(): QcTab {
  const pref = useAtomValue(qcTabAtom)
  const selected = useAtomValue(selectedSampleAtom)
  const sample = useWorkspace((s) => {
    const id = selected && s.doc.samples[selected] ? selected : s.doc.sampleOrder[0]
    return id ? s.doc.samples[id] : undefined
  })
  return pref ?? (sample && looksLikeCytof(sample.params) ? 'cytof' : 'qc')
}
