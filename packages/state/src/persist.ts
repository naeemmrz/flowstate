import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { openDB } from 'idb'
import {
  DEFAULT_LAYOUT_STYLE,
  type LayoutDoc,
  type LayoutItem,
  newWorkspace,
  type WorkspaceDoc,
} from './document'

const DB = 'flowstate'
const db = () =>
  openDB(DB, 1, {
    upgrade(d) {
      d.createObjectStore('fcs')
      d.createObjectStore('project')
    },
  })

export async function saveFcs(key: string, bytes: Uint8Array): Promise<void> {
  await (await db()).put('fcs', bytes, key)
}
export async function loadFcs(key: string): Promise<Uint8Array | undefined> {
  return (await db()).get('fcs', key)
}
export async function deleteFcs(key: string): Promise<void> {
  await (await db()).delete('fcs', key)
}

export async function saveAutosave(doc: WorkspaceDoc): Promise<void> {
  await (await db()).put('project', doc, 'autosave')
}
export async function loadAutosave(): Promise<WorkspaceDoc | undefined> {
  const d = await (await db()).get('project', 'autosave')
  return d && migrate(d)
}
export async function clearAutosave(): Promise<void> {
  await (await db()).delete('project', 'autosave')
}

/** Small structured-clone values kept next to the autosave (file associations, recent handles). */
export async function putStored(key: string, value: unknown): Promise<void> {
  await (await db()).put('project', value, key)
}
export async function getStored<T>(key: string): Promise<T | undefined> {
  return (await db()).get('project', key)
}
export async function deleteStored(key: string): Promise<void> {
  await (await db()).delete('project', key)
}

/** Single-page layouts (top-level `items`) become one-page layouts; style gains new defaults. */
function migrateLayout(raw: LayoutDoc): LayoutDoc {
  const { items, ...l } = raw as LayoutDoc & { items?: LayoutItem[] }
  const pages =
    Array.isArray(l.pages) && l.pages.length > 0
      ? l.pages
      : [{ id: `${l.id}-p1`, items: items ?? [] }]
  return { ...l, pages, style: { ...DEFAULT_LAYOUT_STYLE, ...l.style } }
}

/** Older documents are upgraded here; anything unknown starts a fresh workspace. */
export function migrate(raw: unknown): WorkspaceDoc {
  const d = raw as Partial<WorkspaceDoc> | undefined
  if (d?.schemaVersion === 2) {
    // Fields added after the first v2 documents were saved get defaults here.
    return {
      ...newWorkspace(),
      ...d,
      layouts: Object.fromEntries(
        Object.entries(d.layouts ?? {}).map(([k, l]) => [k, migrateLayout(l)]),
      ),
      layoutOrder: d.layoutOrder ?? [],
      steps: d.steps ?? {},
      stepOrder: d.stepOrder ?? [],
    } as WorkspaceDoc
  }
  return newWorkspace()
}

export const BUNDLE_EXT = '.flowstate'

/** A bundle is a zip: `project.json` plus every referenced FCS under `fcs/<key>`. */
export async function exportBundle(doc: WorkspaceDoc, includeFcs = true): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = { 'project.json': strToU8(JSON.stringify(doc)) }
  if (includeFcs) {
    for (const s of Object.values(doc.samples)) {
      const bytes = await loadFcs(s.fcsKey)
      if (bytes) files[`fcs/${s.fcsKey}`] = bytes
    }
  }
  return zipSync(files, { level: 1 })
}

export async function importBundle(bytes: Uint8Array): Promise<WorkspaceDoc> {
  const files = unzipSync(bytes)
  const json = files['project.json']
  if (!json) throw new Error('Not a FlowState project: project.json is missing')
  const doc = migrate(JSON.parse(strFromU8(json)))
  for (const [path, data] of Object.entries(files)) {
    if (path.startsWith('fcs/')) await saveFcs(path.slice(4), data)
  }
  return doc
}
