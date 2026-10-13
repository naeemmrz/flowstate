import { atom } from 'jotai'
import type { VerifyRow } from '../../wsp/convert'
import type { ImportedWorkspace } from '../../wsp/types'

export type WspStage =
  | {
      stage: 'review'
      fileName: string
      imp: ImportedWorkspace
      /** doc sample id per workspace sample (null = not imported) */
      mapping: (string | null)[]
      reasons: (string | null)[]
      /** Gating-ML only: document samples the template applies to */
      applyTo: string[]
    }
  | { stage: 'running'; fileName: string }
  | { stage: 'done'; fileName: string; rows: VerifyRow[]; notes: string[]; warnings: string[] }
  | { stage: 'error'; fileName: string; message: string }

export const wspImportAtom = atom<WspStage | null>(null)
