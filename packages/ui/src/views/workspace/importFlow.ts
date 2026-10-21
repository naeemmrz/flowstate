import { DEFAULT_GROUP_ID, newId, useWorkspace } from '@flowstate/state'
import { importFiles } from '../../runtime'
import type { DroppedGroup } from './dnd'
import { findDuplicates } from './samples'
import type { ImportReport } from './state'

/** Import files, then report failures, skipped non-FCS files and duplicates (never silent). */
export async function runImport(
  files: File[],
  skipped: string[] = [],
  groupId: string = DEFAULT_GROUP_ID,
): Promise<ImportReport> {
  const { added, failed, warnings, opened } = await importFiles(files, groupId)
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
    warnings,
    opened,
  }
}

/** Id of the group called `name`, creating it when the workspace has none by that name. */
export function ensureGroup(name: string): string {
  const ws = useWorkspace.getState()
  const hit = Object.values(ws.doc.groups).find((g) => g.name === name)
  if (hit) return hit.id
  const id = newId()
  ws.dispatch({ type: 'addGroup', id, name })
  return id
}

/** Import dropped folders as groups named after them; loose files go to `defaultGroup`. */
export async function runGroupedImport(
  dropped: { groups: DroppedGroup[]; loose: File[]; skipped: string[] },
  defaultGroup: string = DEFAULT_GROUP_ID,
): Promise<{ report: ImportReport; groupId: string | null }> {
  const report: ImportReport = {
    at: Date.now(),
    added: 0,
    failed: [],
    skipped: dropped.skipped,
    duplicates: [],
    warnings: [],
    opened: [],
  }
  const add = (r: ImportReport) => {
    report.added += r.added
    report.failed.push(...r.failed)
    report.duplicates.push(...r.duplicates)
    report.warnings.push(...r.warnings)
    report.opened.push(...r.opened)
  }
  let groupId: string | null = null
  for (const g of dropped.groups) {
    const id = ensureGroup(g.name)
    groupId = id
    add(await runImport(g.files, [], id))
  }
  if (dropped.loose.length > 0) {
    add(await runImport(dropped.loose, [], defaultGroup))
    if (dropped.groups.length === 0) groupId = null
  }
  return { report, groupId }
}
