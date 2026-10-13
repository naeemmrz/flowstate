import { DEFAULT_GROUP_ID, useWorkspace } from '@flowstate/state'
import { importFiles } from '../../runtime'
import { findDuplicates } from './samples'
import type { ImportReport } from './state'

/** Import files, then report failures, skipped non-FCS files and duplicates (never silent). */
export async function runImport(
  files: File[],
  skipped: string[] = [],
  groupId: string = DEFAULT_GROUP_ID,
): Promise<ImportReport> {
  const { added, failed } = await importFiles(files, groupId)
  const doc = useWorkspace.getState().doc
  const dups = findDuplicates(
    doc.sampleOrder.flatMap((id) => (doc.samples[id] ? [doc.samples[id]] : [])),
  )
  return {
    at: Date.now(),
    added: added.length,
    failed,
    skipped,
    duplicates: added.filter((id) => dups.has(id)).map((id) => doc.samples[id]?.name ?? id),
  }
}
