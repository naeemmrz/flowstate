import { atom } from 'jotai'
import type { DuplicateMode, ImportPlan, VerifyRow } from '../../wsp/convert'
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
      /** doc sample ids whose gates on missing parameters the user chose to skip */
      skipMissing?: string[]
      /** populations that already exist in the target group */
      duplicates?: DuplicateMode
      /** `<workspace sample index>:<doc sample id>` pairs the user confirmed despite a $TOT/$FIL/… mismatch */
      confirmed?: string[]
    }
  | { stage: 'running'; fileName: string }
  | {
      stage: 'done'
      fileName: string
      rows: VerifyRow[]
      notes: string[]
      /** Notes on what was done differently from FlowJo without losing anything. */
      info?: string[]
      warnings: string[]
      /** Gating-ML: a template was applied; there are no FlowJo counts to verify against */
      template?: boolean
      created?: ImportPlan['created']
    }
  | { stage: 'error'; fileName: string; message: string }

export const wspImportAtom = atom<WspStage | null>(null)
