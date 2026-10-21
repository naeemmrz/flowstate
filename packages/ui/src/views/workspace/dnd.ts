import { isFcsName, isWorkspaceName } from './samples'

export const SAMPLE_DRAG_MIME = 'application/x-flowstate-samples'

interface FsEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?: (ok: (f: File) => void, err: (e: unknown) => void) => void
  createReader?: () => {
    readEntries: (ok: (e: FsEntry[]) => void, err: (e: unknown) => void) => void
  }
}

const readFile = (e: FsEntry) =>
  new Promise<File | null>((resolve) =>
    e.file ? e.file(resolve, () => resolve(null)) : resolve(null),
  )

async function readAll(e: FsEntry): Promise<FsEntry[]> {
  const reader = e.createReader?.()
  if (!reader) return []
  const out: FsEntry[] = []
  for (;;) {
    const batch = await new Promise<FsEntry[]>((ok) => reader.readEntries(ok, () => ok([])))
    if (batch.length === 0) return out
    out.push(...batch)
  }
}

async function walk(e: FsEntry, out: File[]) {
  if (e.isFile) {
    const f = await readFile(e)
    if (f) out.push(f)
  } else if (e.isDirectory) {
    for (const child of await readAll(e)) await walk(child, out)
  }
}

/** Every file in a drop, descending into dropped folders. Non-FCS files are returned separately. */
export async function collectDroppedFiles(
  dt: DataTransfer,
): Promise<{ fcs: File[]; skipped: string[] }> {
  const all: File[] = []
  const entries: FsEntry[] = []
  for (const item of Array.from(dt.items ?? [])) {
    const entry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }
    ).webkitGetAsEntry?.()
    if (entry) entries.push(entry)
  }
  if (entries.length > 0) for (const e of entries) await walk(e, all)
  else all.push(...Array.from(dt.files))
  return {
    fcs: all.filter((f) => isFcsName(f.name) || isWorkspaceName(f.name)),
    skipped: all.filter((f) => !isFcsName(f.name) && !isWorkspaceName(f.name)).map((f) => f.name),
  }
}

export interface DroppedGroup {
  /** Folder name (nested folders are joined with " / "). */
  name: string
  files: File[]
}

async function walkGroups(
  e: FsEntry,
  path: string[],
  groups: Map<string, File[]>,
  loose: File[],
  skipped: string[],
) {
  if (e.isFile) {
    const f = await readFile(e)
    if (!f) return
    // a FlowJo workspace / Gating-ML file goes to the workspace import, wherever it was dropped
    if (isWorkspaceName(f.name)) return void loose.push(f)
    if (!isFcsName(f.name)) return void skipped.push(f.name)
    if (path.length === 0) loose.push(f)
    else {
      const key = path.join(' / ')
      groups.set(key, [...(groups.get(key) ?? []), f])
    }
  } else if (e.isDirectory) {
    for (const child of await readAll(e))
      await walkGroups(child, [...path, e.name], groups, loose, skipped)
  }
}

/**
 * Like `collectDroppedFiles`, but a dropped folder becomes a group named after it: one group per
 * folder that directly holds FCS files. Files dropped on their own are returned as `loose`.
 */
export async function collectDroppedGroups(
  dt: DataTransfer,
): Promise<{ groups: DroppedGroup[]; loose: File[]; skipped: string[] }> {
  const entries: FsEntry[] = []
  for (const item of Array.from(dt.items ?? [])) {
    const entry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }
    ).webkitGetAsEntry?.()
    if (entry) entries.push(entry)
  }
  const groups = new Map<string, File[]>()
  const loose: File[] = []
  const skipped: string[] = []
  if (entries.length === 0) {
    for (const f of Array.from(dt.files)) {
      if (isFcsName(f.name) || isWorkspaceName(f.name)) loose.push(f)
      else skipped.push(f.name)
    }
    return { groups: [], loose, skipped }
  }
  for (const e of entries) await walkGroups(e, [], groups, loose, skipped)
  return { groups: [...groups].map(([name, files]) => ({ name, files })), loose, skipped }
}
