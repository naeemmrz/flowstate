import { isFcsName } from './samples'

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
    fcs: all.filter((f) => isFcsName(f.name)),
    skipped: all.filter((f) => !isFcsName(f.name)).map((f) => f.name),
  }
}
