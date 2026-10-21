import { DEFAULT_GROUP_ID, newId, useWorkspace } from '@flowstate/state'
import { getDefaultStore } from 'jotai'
import { importFiles, useRuntime } from '../../runtime'
import { viewAtom } from '../../shell/atoms'
import type { DroppedGroup } from './dnd'
import { ruleMoves } from './groupRules'
import { findDuplicates, isFcsName, isWorkspaceName } from './samples'
import type { ImportReport } from './state'
import { openWorkspaceFile } from './WspImport'
import { wspImportAtom } from './wspState'

/** An XML document (FlowJo workspace or Gating-ML) whatever its name says. */
async function looksLikeXml(f: File): Promise<boolean> {
  if (isWorkspaceName(f.name)) return true
  if (isFcsName(f.name)) return false
  const head = new TextDecoder().decode(await f.slice(0, 256).arrayBuffer())
  return /^\uFEFF?\s*</.test(head)
}

/**
 * FlowJo workspaces and Gating-ML files handed to the FCS import open in the workspace import
 * review (one at a time); returns the names opened and the files left to import as FCS. The
 * review shows "Reading…" at once and opens (`open`) once the FCS files of the same drop are in,
 * so its samples are matched against them.
 */
export async function routeWorkspaceFiles(files: File[]): Promise<{
  fcs: File[]
  workspaces: string[]
  extra: string[]
  open: () => Promise<void>
}> {
  const fcs: File[] = []
  const xml: File[] = []
  for (const f of files) ((await looksLikeXml(f)) ? xml : fcs).push(f)
  const [first, ...rest] = xml
  const engine = useRuntime.getState().engine
  let open = async (): Promise<void> => undefined
  if (first && engine) {
    const store = getDefaultStore()
    store.set(viewAtom, 'workspace')
    store.set(wspImportAtom, { stage: 'running', fileName: first.name })
    open = () => openWorkspaceFile(first, engine, (v) => store.set(wspImportAtom, v))
  }
  return {
    fcs,
    workspaces: first && engine ? [first.name] : [],
    extra: [...(first && !engine ? [first] : []), ...rest].map((f) => f.name),
    open,
  }
}

/** Import files, then report failures, skipped non-FCS files and duplicates (never silent). */
export async function runImport(
  files: File[],
  skipped: string[] = [],
  groupId: string = DEFAULT_GROUP_ID,
): Promise<ImportReport> {
  const routed = await routeWorkspaceFiles(files)
  let result: Awaited<ReturnType<typeof importFiles>>
  try {
    result =
      routed.fcs.length > 0
        ? await importFiles(routed.fcs, groupId)
        : { added: [], failed: [], warnings: [], opened: [] }
  } finally {
    // the workspace review opens after the FCS files of the same drop, matched against them
    void routed.open()
  }
  const { added, failed, warnings, opened } = result
  for (const name of routed.extra)
    failed.push({ name, message: 'one workspace file at a time: import it on its own' })
  const regrouped = applyRules(added)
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
    workspaces: routed.workspaces,
    ...(regrouped.length ? { regrouped } : {}),
  }
}

/** Move newly imported samples into the groups whose rules they match (one undo step). */
function applyRules(ids: string[]): { group: string; count: number }[] {
  const ws = useWorkspace.getState()
  const moves = ruleMoves(ws.doc, ids)
  const key = `rules:${Date.now()}`
  const out: { group: string; count: number }[] = []
  for (const [groupId, sampleIds] of moves) {
    ws.dispatch({ type: 'moveSamples', sampleIds, groupId }, key, {
      label: 'Sort imported samples by group rules',
    })
    out.push({ group: ws.doc.groups[groupId]?.name ?? groupId, count: sampleIds.length })
  }
  return out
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
    report.workspaces = [...(report.workspaces ?? []), ...(r.workspaces ?? [])]
    report.added += r.added
    report.failed.push(...r.failed)
    report.duplicates.push(...r.duplicates)
    report.warnings.push(...r.warnings)
    report.opened.push(...r.opened)
    if (r.regrouped) report.regrouped = [...(report.regrouped ?? []), ...r.regrouped]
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

/** One report for imports that overlapped: `prev` finished while `next` was still running. */
export function mergeReports(
  prev: ImportReport | null,
  next: ImportReport,
  startedAt: number,
): ImportReport {
  if (!prev || prev.at < startedAt) return next
  return {
    at: next.at,
    added: prev.added + next.added,
    failed: [...prev.failed, ...next.failed],
    skipped: [...prev.skipped, ...next.skipped],
    duplicates: [...prev.duplicates, ...next.duplicates],
    warnings: [...prev.warnings, ...next.warnings],
    opened: [...prev.opened, ...next.opened],
    workspaces: [...(prev.workspaces ?? []), ...(next.workspaces ?? [])],
    regrouped: [...(prev.regrouped ?? []), ...(next.regrouped ?? [])],
  }
}

/** Nothing worth a report: the files were all workspaces, opened in the review panel. */
export const onlyWorkspaces = (r: ImportReport) =>
  r.added === 0 &&
  r.failed.length + r.skipped.length + r.warnings.length + r.opened.length === 0 &&
  (r.workspaces?.length ?? 0) > 0
