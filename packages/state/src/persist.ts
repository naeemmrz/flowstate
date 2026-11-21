import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { type IDBPDatabase, openDB } from 'idb'
import type { WorkspaceDoc } from './document'
import { migratePaths } from './popref'
import { type CheckedDoc, checkDoc, ProjectError } from './validate'

const DB = 'flowstate'
let dbp: Promise<IDBPDatabase> | null = null
const db = () =>
  (dbp ??= openDB(DB, 1, {
    upgrade(d) {
      d.createObjectStore('fcs')
      d.createObjectStore('project')
    },
    terminated() {
      dbp = null
    },
  }).catch((e) => {
    dbp = null
    throw e
  }))

/**
 * FCS bytes are stored in chunks (`<key>/0`, `<key>/1`, …) under a manifest at `<key>`:
 * Chromium rejects single IndexedDB values of about 127 MB and more. Older stores hold the
 * whole file as one Uint8Array at `<key>`; those still load.
 */
export const FCS_CHUNK = 32 * 1024 * 1024

interface FcsManifest {
  chunks: number
  size: number
}
const isManifest = (v: unknown): v is FcsManifest =>
  typeof v === 'object' && v !== null && 'chunks' in v && 'size' in v
const chunkKey = (key: string, i: number) => `${key}/${i}`
/** Store key -> the FCS key it belongs to (a chunk's prefix, or the key itself). */
export const fcsKeyOf = (storeKey: string) => storeKey.split('/')[0] as string
const chunkRange = (key: string) => IDBKeyRange.bound(`${key}/`, `${key}/￿`)

/**
 * Store FCS bytes. A Blob (File) is read one chunk at a time, so the whole file never has to sit
 * in memory for this. Chunks go first and the manifest last: a manifest means complete data.
 */
export async function saveFcs(key: string, data: Uint8Array | Blob): Promise<void> {
  // Other tabs must see the key as referenced before any chunk of it exists.
  writing.add(key)
  await publishRefs().catch(() => undefined)
  try {
    await writeFcs(key, data)
  } finally {
    writing.delete(key)
    written.set(key, Date.now())
  }
}

async function writeFcs(key: string, data: Uint8Array | Blob): Promise<void> {
  const d = await db()
  const size = data instanceof Blob ? data.size : data.byteLength
  const chunks = Math.max(1, Math.ceil(size / FCS_CHUNK))
  try {
    for (let i = 0; i < chunks; i++) {
      const a = i * FCS_CHUNK
      const b = Math.min(size, a + FCS_CHUNK)
      // A view would be cloned with its whole buffer; slice copies just this chunk. (Blob chunks
      // would spare the copy but are not counted by the storage estimate in Chromium.)
      const part =
        data instanceof Blob
          ? new Uint8Array(await data.slice(a, b).arrayBuffer())
          : data.slice(a, b)
      await d.put('fcs', part, chunkKey(key, i))
    }
    await d.put('fcs', { chunks, size } satisfies FcsManifest, key)
  } catch (e) {
    await deleteFcs(key).catch(() => undefined)
    throw e
  }
}

/** A stored chunk's bytes (chunks are Uint8Array, or Blob since streamed imports). */
async function chunkBytes(v: unknown): Promise<Uint8Array | undefined> {
  if (v instanceof Uint8Array) return v
  if (v instanceof Blob) return new Uint8Array(await v.arrayBuffer())
  return undefined
}
const chunkSize = (v: unknown) =>
  v instanceof Blob ? v.size : ((v as { byteLength?: number } | undefined)?.byteLength ?? 0)

export async function loadFcs(key: string): Promise<Uint8Array | undefined> {
  const d = await db()
  const head: unknown = await d.get('fcs', key)
  if (head instanceof Uint8Array) return head
  if (head instanceof ArrayBuffer) return new Uint8Array(head)
  if (!isManifest(head)) return undefined
  const out = new Uint8Array(head.size)
  let at = 0
  for (let i = 0; i < head.chunks; i++) {
    const part = await chunkBytes(await d.get('fcs', chunkKey(key, i)))
    if (!part) return undefined
    out.set(part, at)
    at += part.byteLength
  }
  return at === head.size ? out : undefined
}

/**
 * Random access to a stored file without assembling it: reads only the chunks a range touches.
 * Every read returns fresh bytes (callers may transfer them to a worker).
 */
export async function fcsSource(
  key: string,
): Promise<{ size: number; read(begin: number, end: number): Promise<Uint8Array> } | undefined> {
  const d = await db()
  const head: unknown = await d.get('fcs', key)
  if (head instanceof Uint8Array || head instanceof ArrayBuffer) {
    const all = head instanceof Uint8Array ? head : new Uint8Array(head)
    return { size: all.byteLength, read: async (a, b) => all.slice(a, b) }
  }
  if (!isManifest(head)) return undefined
  let cached: { i: number; part: Uint8Array } | null = null
  const chunk = async (i: number) => {
    if (cached?.i === i) return cached.part
    const part = await chunkBytes(await d.get('fcs', chunkKey(key, i)))
    if (!part) throw new Error('The stored FCS data is incomplete')
    cached = { i, part }
    return part
  }
  return {
    size: head.size,
    async read(a, b) {
      const out = new Uint8Array(Math.max(0, b - a))
      for (let at = a; at < b; ) {
        const i = Math.floor(at / FCS_CHUNK)
        const part = await chunk(i)
        const off = at - i * FCS_CHUNK
        const n = Math.min(b - at, part.byteLength - off)
        if (n <= 0) throw new Error('The stored FCS data is incomplete')
        out.set(part.subarray(off, off + n), at - a)
        at += n
      }
      return out
    },
  }
}

/** Remove a stored file with all its chunks. */
export async function deleteFcs(key: string): Promise<void> {
  const tx = (await db()).transaction('fcs', 'readwrite')
  await Promise.all([tx.store.delete(key), tx.store.delete(chunkRange(key)), tx.done])
}

/*
 * Several tabs share the store. Each tab publishes the FCS keys it references (document, undo
 * history, imports in progress) under `tabrefs/<tab id>` in the project store, and holds a Web
 * Lock named after its id for as long as it lives (the browser drops it when the page goes, even
 * on a crash). A sweep keeps every key a live tab references; without Web Locks a heartbeat
 * younger than REFS_TTL_MS counts as live. Keys are published before their chunks are written,
 * and the sweep lists stored keys before reading the refs, so a write can't slip between them.
 */
const TAB_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
const REFS = 'tabrefs/'
const refsKey = (tab: string) => `${REFS}${tab}`
const lockName = (tab: string) => `flowstate-tab-${tab}`
const refsRange = () => IDBKeyRange.bound(REFS, `${REFS}\uffff`)
/** Without Web Locks, a tab whose heartbeat is older than this is gone. */
export const REFS_TTL_MS = 3 * 60_000
/** Recently written keys stay published this long, until the document that uses them is published. */
const WRITTEN_TTL_MS = 2 * 60_000
const writing = new Set<string>()
const written = new Map<string, number>()
let refSource: () => Iterable<string> = () => []

interface TabRefs {
  keys: string[]
  at: number
}
interface Locks {
  request: <T>(name: string, opts: object, f: (lock: unknown) => Promise<T>) => Promise<T>
  query: () => Promise<{ held?: { name?: string }[] }>
}
const locks = () => (globalThis.navigator as { locks?: Locks } | undefined)?.locks

/*
 * A project (doc id) is open in at most one tab: the tab holds the exclusive lock
 * `flowstate-doc-<id>` while it has that project open. Another tab never adopts, autosaves over or
 * restores into a held project; it opens a copy (new id) instead.
 */
const DOC_LOCK = 'flowstate-doc-'
let docLock: { id: string; release: () => void } | null = null
const claiming = new Map<string, Promise<boolean>>()

/** The project this tab holds the lock of. */
export const claimedDoc = (): string | null => docLock?.id ?? null

/**
 * Hold the lock of project `id` (releasing the previous one); false when another tab has it open.
 * `waitMs` waits that long for it (a reloading tab's previous page may still hold it).
 */
export function claimDoc(id: string, waitMs = 0): Promise<boolean> {
  if (docLock?.id === id) return Promise.resolve(true)
  const l = locks()
  if (!l) {
    docLock = { id, release: () => undefined }
    return Promise.resolve(true)
  }
  const running = claiming.get(id)
  if (running) return running
  const p = new Promise<boolean>((resolve) => {
    const signal =
      waitMs > 0 && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(waitMs)
        : undefined
    const opts = signal ? { mode: 'exclusive', signal } : { mode: 'exclusive', ifAvailable: true }
    l.request(`${DOC_LOCK}${id}`, opts, (lock) => {
      if (!lock) {
        resolve(false)
        return Promise.resolve()
      }
      return new Promise<void>((release) => {
        const prev = docLock
        docLock = { id, release }
        prev?.release()
        resolve(true)
      })
    }).catch(() => resolve(false))
  }).finally(() => claiming.delete(id))
  claiming.set(id, p)
  return p
}

/** Projects other tabs have open now (empty without Web Locks). */
export async function docsOpenElsewhere(): Promise<Set<string>> {
  const l = locks()
  const out = new Set<string>()
  if (!l) return out
  const held = (await l.query().catch(() => ({ held: [] }))).held ?? []
  for (const h of held)
    if (h.name?.startsWith(DOC_LOCK)) {
      const id = h.name.slice(DOC_LOCK.length)
      if (id !== docLock?.id) out.add(id)
    }
  return out
}

let tabLock: Promise<void> | null = null
/** Hold this tab's lock until the page goes away (resolves once it is held). */
function holdTabLock(): Promise<void> {
  const l = locks()
  if (!l) return Promise.resolve()
  tabLock ??= new Promise<void>((held) => {
    void l.request(lockName(TAB_ID), { mode: 'exclusive' }, () => {
      held()
      return new Promise<never>(() => undefined)
    })
  })
  return tabLock
}

/** What this tab references; called on every publish and sweep. */
export function setFcsRefSource(f: () => Iterable<string>) {
  refSource = f
}

function localRefs(): Set<string> {
  const keys = new Set(refSource())
  for (const k of writing) keys.add(k)
  return keys
}

/** Publish this tab's referenced keys (with recent writes, which its document may not show yet). */
export async function publishRefs(): Promise<void> {
  await holdTabLock()
  const keys = localRefs()
  const now = Date.now()
  for (const [k, at] of written) {
    if (now - at > WRITTEN_TTL_MS) written.delete(k)
    else keys.add(k)
  }
  await (await db()).put('project', { keys: [...keys], at: now } satisfies TabRefs, refsKey(TAB_ID))
}

/** Keys referenced by other live tabs; drops the refs of tabs that are gone. */
async function otherTabsRefs(): Promise<Set<string>> {
  const l = locks()
  const held = l ? new Set(((await l.query()).held ?? []).map((x) => x.name ?? '')) : null
  const d = await db()
  const out = new Set<string>()
  const tx = d.transaction('project', 'readwrite')
  let cur = await tx.store.openCursor(refsRange())
  const now = Date.now()
  while (cur) {
    const tab = String(cur.key).slice(REFS.length)
    const v = cur.value as TabRefs
    const live = held ? held.has(lockName(tab)) : now - v.at <= REFS_TTL_MS
    if (tab !== TAB_ID) {
      if (!live) await cur.delete()
      else for (const k of v.keys) out.add(k)
    }
    cur = await cur.continue()
  }
  await tx.done
  return out
}

const exclusive = <T>(f: () => Promise<T>): Promise<T> => {
  const l = locks()
  return l ? l.request('flowstate-sweep', { mode: 'exclusive' }, f) : f()
}

/**
 * Delete stored FCS files (chunks included) that neither `keep`, this tab's references, any
 * other live tab's references nor a retained autosave slot name; returns how many.
 */
export async function sweepFcs(keep: Iterable<string> = []): Promise<number> {
  return (await sweepFcsReport(keep)).files
}

/**
 * `sweepFcs`, also reporting the bytes freed. `ownDoc` is this tab's live document: its autosave
 * slot may lag behind it, and its references are this tab's own.
 */
export function sweepFcsReport(
  keep: Iterable<string> = [],
  ownDoc?: string,
): Promise<{ files: number; bytes: number }> {
  return exclusive(async () => {
    const d = await db()
    const stored = new Set((await d.getAllKeys('fcs')).map((k) => fcsKeyOf(String(k))))
    const used = await otherTabsRefs()
    for (const k of await autosavedKeys(ownDoc)) used.add(k)
    for (const k of keep) used.add(k)
    for (const k of localRefs()) used.add(k)
    let files = 0
    let bytes = 0
    for (const key of stored) {
      if (used.has(key)) continue
      bytes += await storedSize(key)
      await deleteFcs(key)
      files++
    }
    return { files, bytes }
  })
}

/** Bytes a stored file takes: its manifest's size, else the sum of its (orphaned) chunks. */
async function storedSize(key: string): Promise<number> {
  const d = await db()
  const head: unknown = await d.get('fcs', key)
  if (head instanceof Uint8Array) return head.byteLength
  if (head instanceof ArrayBuffer) return head.byteLength
  if (isManifest(head)) return head.size
  let n = 0
  let cur = await d.transaction('fcs').store.openCursor(chunkRange(key))
  while (cur) {
    n += chunkSize(cur.value)
    cur = await cur.continue()
  }
  return n
}

/** Bytes stored for these FCS keys (whatever references them). */
export async function storedFcsBytes(keys: Iterable<string>): Promise<number> {
  let n = 0
  for (const k of keys) n += await storedSize(k)
  return n
}

/*
 * Autosaves are kept per project: the document at `autosave/<doc id>`, its file association at
 * `autosave-file/<doc id>`, and an index of the slots (newest first, at most AUTOSAVE_SLOTS).
 * Each tab remembers its project's id in sessionStorage, so a reload brings back that tab's
 * project; a new tab gets the most recently saved one unless another tab has it open.
 */
export const AUTOSAVE_SLOTS = 5
const INDEX = 'autosave-index'
const LEGACY = 'autosave'
const LEGACY_FILE = 'autosave-file'
const SLOT = 'autosave/'
const slotKey = (id: string) => `${SLOT}${id}`
const slotRange = () => IDBKeyRange.bound(SLOT, `${SLOT}\uffff`)
/** Where the UI keeps a slot's file association. */
export const autosaveFileKey = (id: string) => `${LEGACY_FILE}/${id}`
const TAB_DOC = 'flowstate-doc-id'

export interface AutosaveEntry {
  docId: string
  name: string
  savedAt: number
  samples: number
  filePath?: string
}

/**
 * FlowState's own tab bar runs each tab as a page with `?tab=<id>` (sharing the browser tab's
 * sessionStorage), so each keeps its project under its own key. `doc=<id>` names the project a
 * tab had open last time (tabs brought back after a restart); `fresh=1` marks a new, empty tab.
 */
function urlParam(name: string): string | null {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get(name)
  } catch {
    return null
  }
}
const tabDocKey = () => {
  const tab = urlParam('tab')
  return tab ? `${TAB_DOC}:${tab}` : TAB_DOC
}
function tabDoc(): string | null {
  try {
    return globalThis.sessionStorage?.getItem(tabDocKey()) ?? urlParam('doc')
  } catch {
    return urlParam('doc')
  }
}
function setTabDoc(id: string) {
  try {
    globalThis.sessionStorage?.setItem(tabDocKey(), id)
  } catch {
    // storage blocked: reloads fall back to the newest slot
  }
}

/**
 * Slots past the cap, oldest first to go; empty projects go before ones with samples. `keep` and
 * `pinned` (projects open in other tabs) never go.
 */
export function autosaveOverflow(
  index: AutosaveEntry[],
  keep: string,
  pinned: ReadonlySet<string> = new Set(),
): AutosaveEntry[] {
  const rest = index.filter((e) => e.docId !== keep && !pinned.has(e.docId))
  const room = Math.max(0, AUTOSAVE_SLOTS - (index.length - rest.length))
  if (rest.length <= room) return []
  const order = [...rest].sort(
    (a, b) => Number(a.samples > 0) - Number(b.samples > 0) || a.savedAt - b.savedAt,
  )
  return order.slice(0, rest.length - room)
}

/**
 * Save the document to its project's slot (and make it this tab's project). A project another
 * tab has open is never written from here; returns false then.
 */
export async function saveAutosave(doc: WorkspaceDoc, filePath?: string): Promise<boolean> {
  if (autosavePaused) return false
  const elsewhere = await docsOpenElsewhere()
  if (elsewhere.has(doc.id)) return false
  setTabDoc(doc.id)
  await writeSlot(doc, filePath, elsewhere)
  return true
}

async function writeSlot(doc: WorkspaceDoc, filePath: string | undefined, open: Set<string>) {
  const tx = (await db()).transaction('project', 'readwrite')
  const index: AutosaveEntry[] = (await tx.store.get(INDEX)) ?? []
  const entry: AutosaveEntry = {
    docId: doc.id,
    name: doc.name,
    savedAt: Date.now(),
    samples: doc.sampleOrder.length,
  }
  if (filePath) entry.filePath = filePath
  const next = [entry, ...index.filter((e) => e.docId !== doc.id)]
  // projects open in other tabs keep their slots
  const drop = new Set(autosaveOverflow(next, doc.id, open).map((e) => e.docId))
  await Promise.all([
    tx.store.put(doc, slotKey(doc.id)),
    tx.store.put(
      next.filter((e) => !drop.has(e.docId)),
      INDEX,
    ),
    ...[...drop].flatMap((id) => [
      tx.store.delete(slotKey(id)),
      tx.store.delete(autosaveFileKey(id)),
    ]),
  ])
  await tx.done
}

const PENDING = 'flowstate.pending'
const pendingKey = (docId: string) => `${PENDING}/${docId}`

/** Pending copies in localStorage: [storage key, raw value] (one per project, plus the pre-tab one). */
function pendingStashes(): [string, string][] {
  const out: [string, string][] = []
  try {
    const ls = globalThis.localStorage
    if (!ls) return out
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i)
      if (k && (k === PENDING || k.startsWith(`${PENDING}/`))) {
        const v = ls.getItem(k)
        if (v) out.push([k, v])
      }
    }
  } catch {
    // storage blocked
  }
  return out
}
const dropStash = (k: string) => {
  try {
    globalThis.localStorage?.removeItem(k)
  } catch {
    // ignore
  }
}

/**
 * Emergency copy of a document whose autosave had not been written yet when the page went away.
 * localStorage writes are synchronous, so this survives a reload or close where an IndexedDB
 * transaction started during unload may not. `loadAutosave` folds it back into the slots. Each
 * project has its own copy, so two tabs closing together don't overwrite each other's.
 */
export function stashPendingAutosave(doc: WorkspaceDoc): void {
  if (autosavePaused) return
  try {
    globalThis.localStorage?.setItem(pendingKey(doc.id), JSON.stringify({ docId: doc.id, doc }))
  } catch {
    // quota or storage blocked: the IndexedDB save started alongside may still land
  }
}
export function clearPendingAutosave(docId: string): void {
  dropStash(pendingKey(docId))
  for (const [k, raw] of pendingStashes()) {
    try {
      if (k === PENDING && (JSON.parse(raw) as { docId?: string }).docId === docId) dropStash(k)
    } catch {
      dropStash(k)
    }
  }
}
/** Write leftover pending copies to their slots, except those of projects open in other tabs. */
async function restorePendingAutosave(): Promise<void> {
  const elsewhere = await docsOpenElsewhere()
  for (const [k, raw] of pendingStashes()) {
    let doc: unknown
    try {
      doc = (JSON.parse(raw) as { doc?: unknown }).doc
      const restored = migrate(doc)
      // that tab is alive and saves its own project
      if (elsewhere.has(restored.id)) continue
      await writeSlot(restored, undefined, elsewhere)
    } catch (e) {
      // a copy that fails the checks is kept aside; unparseable text is dropped
      if (e instanceof ProjectError) await putDamaged(doc, e.message).catch(() => undefined)
    }
    dropStash(k)
  }
}

/** The pre-slot single autosave becomes a slot. */
async function migrateLegacyAutosave(): Promise<void> {
  const d = await db()
  const legacy = await d.get('project', LEGACY)
  if (!legacy) return
  let doc: WorkspaceDoc
  try {
    doc = migrate(legacy)
  } catch (e) {
    await putDamaged(legacy, e instanceof Error ? e.message : String(e))
    await d.delete('project', LEGACY)
    await d.delete('project', LEGACY_FILE)
    return
  }
  const file = await d.get('project', LEGACY_FILE)
  if (file) await d.put('project', file, autosaveFileKey(doc.id))
  await saveAutosave(doc)
  await d.delete('project', LEGACY)
  await d.delete('project', LEGACY_FILE)
}

/** What a starting tab restores: a project it may open, or the one it would have opened, held by another tab. */
export type AutosaveRestore = { doc: WorkspaceDoc; own: boolean } | { held: AutosaveEntry }

/**
 * The project to restore: this tab's own (even when empty), else the newest one with samples.
 * `own` says which. The project's lock is claimed here; when another tab has it open, `held`
 * names it instead (a duplicated tab, or a new tab while the last project is open elsewhere).
 */
export async function loadAutosave(): Promise<AutosaveRestore | undefined> {
  await migrateLegacyAutosave()
  const d = await db()
  const mine = tabDoc()
  // a reload: the previous page of this tab may hold the lock for a moment
  const ownClaimed = mine ? await claimDoc(mine, 2000) : false
  await restorePendingAutosave()
  const index: AutosaveEntry[] = (await d.get('project', INDEX)) ?? []
  if (mine) {
    const raw = await d.get('project', slotKey(mine))
    const m = raw && (await checkSlot(mine, raw))
    if (m) {
      if (ownClaimed) return { doc: m, own: true }
      const entry = index.find((e) => e.docId === mine) ?? {
        docId: mine,
        name: m.name,
        savedAt: 0,
        samples: m.sampleOrder.length,
      }
      return { held: entry }
    }
    // this tab's project failed its checks: it is quarantined, the tab starts empty
    if (raw) return undefined
  }
  // a new tab of FlowState's own tab bar starts empty, like a new browser tab; so does a tab
  // brought back after a restart whose project is gone
  if (urlParam('fresh') === '1' || urlParam('doc')) return undefined
  const newest = index.filter((e) => e.samples > 0).sort((a, b) => b.savedAt - a.savedAt)
  for (const e of newest) {
    const raw = await d.get('project', slotKey(e.docId))
    if (!raw) return undefined
    if (await docsOpenElsewhere().then((o) => o.has(e.docId))) return { held: e }
    const doc = await checkSlot(e.docId, raw)
    if (!doc) continue
    if (!(await claimDoc(e.docId))) return { held: e }
    return { doc, own: false }
  }
  return undefined
}

/** A slot's document, checked; one that fails is moved to the damaged list (undefined then). */
async function checkSlot(docId: string, raw: unknown): Promise<WorkspaceDoc | undefined> {
  try {
    return migrate(raw)
  } catch (e) {
    await quarantineAutosave(docId, raw, e instanceof Error ? e.message : String(e))
    return undefined
  }
}

/** A slot's document (a copy for another tab, or "Open recent"). */
export async function readAutosave(docId: string): Promise<WorkspaceDoc | undefined> {
  const raw = await (await db()).get('project', slotKey(docId))
  if (!raw) return undefined
  try {
    return migrate(raw)
  } catch (e) {
    await quarantineAutosave(docId, raw, e instanceof Error ? e.message : String(e))
    throw e
  }
}

/** The autosave slots, newest first. */
export async function listAutosaves(): Promise<AutosaveEntry[]> {
  return ((await (await db()).get('project', INDEX)) ?? []) as AutosaveEntry[]
}

export async function clearAutosave(docId: string): Promise<void> {
  const d = await db()
  const index = await listAutosaves()
  await d.put(
    'project',
    index.filter((e) => e.docId !== docId),
    INDEX,
  )
  await d.delete('project', slotKey(docId))
  await d.delete('project', autosaveFileKey(docId))
}

/** FCS keys used by any retained autosave slot (or the legacy autosave), except `except`'s. */
async function autosavedKeys(except?: string): Promise<Set<string>> {
  const d = await db()
  const docs = [
    ...(await d.getAll('project', slotRange())),
    ...(await d.getAll('project', damagedRange())),
    await d.get('project', LEGACY),
  ] as (Partial<WorkspaceDoc> | undefined)[]
  // copies not yet written to their slots (a tab that went away mid-save)
  for (const [, raw] of pendingStashes()) {
    try {
      docs.push((JSON.parse(raw) as { doc?: Partial<WorkspaceDoc> }).doc)
    } catch {
      // unreadable
    }
  }
  const out = new Set<string>()
  for (const doc of docs)
    if (!except || doc?.id !== except) for (const k of docFcsKeys(doc)) out.add(k)
  return out
}

/*
 * Damaged documents (an autosave that fails its checks, a project the app could not show) are
 * kept aside at `damaged/<doc id>` with an index, never loaded; Open recent offers to download or
 * discard them. Their FCS data stays stored until they are discarded.
 */
const DAMAGED = 'damaged/'
const DAMAGED_INDEX = 'damaged-index'
const damagedKey = (id: string) => `${DAMAGED}${id}`
const damagedRange = () => IDBKeyRange.bound(DAMAGED, `${DAMAGED}\uffff`)

export interface DamagedEntry {
  docId: string
  name: string
  savedAt: number
  /** Why it was set aside. */
  reason: string
}

let autosavePaused = false
/** Stop (or resume) autosaving: a document that failed to render must not overwrite its slot. */
export function pauseAutosave(on: boolean): void {
  autosavePaused = on
}
export const autosaveIsPaused = () => autosavePaused

let quarantined: DamagedEntry[] = []
/** Documents set aside since the last call (to tell the user once). */
export function takeQuarantined(): DamagedEntry[] {
  const out = quarantined
  quarantined = []
  return out
}

/** Keep a damaged document aside (under its id when it has one). */
async function putDamaged(raw: unknown, reason: string): Promise<DamagedEntry> {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { id?: unknown; name?: unknown }
  const entry: DamagedEntry = {
    docId: typeof r.id === 'string' && r.id ? r.id : `damaged-${Date.now().toString(36)}`,
    name: typeof r.name === 'string' ? r.name : 'Untitled',
    savedAt: Date.now(),
    reason,
  }
  const tx = (await db()).transaction('project', 'readwrite')
  const index: DamagedEntry[] = (await tx.store.get(DAMAGED_INDEX)) ?? []
  await Promise.all([
    tx.store.put(raw ?? null, damagedKey(entry.docId)),
    tx.store.put([entry, ...index.filter((e) => e.docId !== entry.docId)], DAMAGED_INDEX),
  ])
  await tx.done
  quarantined.push(entry)
  return entry
}

/** Move a project's autosave (or `raw`, a newer copy of it) to the damaged list. */
export async function quarantineAutosave(
  docId: string,
  raw: unknown,
  reason: string,
): Promise<DamagedEntry> {
  const entry = await putDamaged(raw, reason)
  await clearAutosave(docId)
  return entry
}

export async function listDamaged(): Promise<DamagedEntry[]> {
  return ((await (await db()).get('project', DAMAGED_INDEX)) ?? []) as DamagedEntry[]
}

/** A damaged document as stored. */
export async function readDamaged(docId: string): Promise<unknown> {
  return (await db()).get('project', damagedKey(docId))
}

/** Forget a damaged document (its FCS data goes with the next sweep). */
export async function discardDamaged(docId: string): Promise<void> {
  const tx = (await db()).transaction('project', 'readwrite')
  const index: DamagedEntry[] = (await tx.store.get(DAMAGED_INDEX)) ?? []
  await Promise.all([
    tx.store.delete(damagedKey(docId)),
    tx.store.put(
      index.filter((e) => e.docId !== docId),
      DAMAGED_INDEX,
    ),
  ])
  await tx.done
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

/** Older documents are upgraded and damage repaired (see `checkDoc`); a newer or unreadable one throws a `ProjectError`. */
export function migrate(raw: unknown): WorkspaceDoc {
  return migratePaths(checkDoc(raw).doc)
}

export const BUNDLE_EXT = '.flowstate'

/**
 * Optional bundle content kept by other modules under `<prefix>` (e.g. analysis results under
 * `runs/`). Best effort: a part that fails to write or store is left out.
 */
export interface BundlePart {
  prefix: string
  write(doc: WorkspaceDoc): Promise<Record<string, Uint8Array>>
  store(files: Record<string, Uint8Array>, doc: WorkspaceDoc): Promise<void>
}
const bundleParts = new Map<string, BundlePart>()
export function registerBundlePart(p: BundlePart): void {
  bundleParts.set(p.prefix, p)
}

/**
 * Something that travels in `project.json` next to the document but is not part of it (gating
 * presets live in the app's library): `write` gives its value on save (undefined: nothing), `read`
 * receives it when the project is opened.
 */
export interface ProjectExtra {
  key: string
  write(doc: WorkspaceDoc): unknown
  read(value: unknown, doc: WorkspaceDoc): void
}
const projectExtras = new Map<string, ProjectExtra>()
export function registerProjectExtra(e: ProjectExtra): void {
  projectExtras.set(e.key, e)
}

/** A bundle is a zip: `project.json` plus every referenced FCS under `fcs/<key>`. */
export async function exportBundle(doc: WorkspaceDoc, includeFcs = true): Promise<Uint8Array> {
  const body: Record<string, unknown> = { ...doc }
  for (const e of projectExtras.values()) {
    const v = e.write(doc)
    if (v !== undefined) body[e.key] = v
  }
  const files: Record<string, Uint8Array> = { 'project.json': strToU8(JSON.stringify(body)) }
  if (includeFcs) {
    for (const s of Object.values(doc.samples)) {
      const bytes = await loadFcs(s.fcsKey)
      if (bytes) files[`fcs/${s.fcsKey}`] = bytes
    }
  }
  for (const p of bundleParts.values()) {
    const out = await p.write(doc).catch(() => ({}))
    for (const [k, v] of Object.entries(out)) files[`${p.prefix}${k}`] = v
  }
  return zipSync(files, { level: 1 })
}

/** A project file read and checked, its FCS files not stored yet (see `storeBundle`). */
export interface Bundle extends CheckedDoc {
  fcs: Record<string, Uint8Array>
  /** Files of registered bundle parts, by full path. */
  extra?: Record<string, Uint8Array>
  /** Registered `ProjectExtra` values found in project.json, by key (handed over by `storeBundle`). */
  projectExtras?: Record<string, unknown>
}

/**
 * Read and check a project file without storing anything: a file that cannot be opened throws
 * (a `ProjectError` for a newer or damaged project) before the open project is touched.
 */
export function readBundle(bytes: Uint8Array): Bundle {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new ProjectError(
      'This is not a FlowState project, or the file is incomplete (it is not a readable zip).',
      'damaged',
    )
  }
  const json = files['project.json']
  if (!json) throw new Error('Not a FlowState project: project.json is missing')
  let raw: unknown
  try {
    raw = JSON.parse(strFromU8(json))
  } catch {
    throw new ProjectError('This project is damaged: project.json is not valid JSON.', 'damaged')
  }
  const checked = checkDoc(raw)
  const projectValues: Record<string, unknown> = {}
  for (const k of projectExtras.keys()) {
    const d = checked.doc as unknown as Record<string, unknown>
    if (k in d) {
      projectValues[k] = d[k]
      delete d[k]
    }
  }
  checked.doc = migratePaths(checked.doc)
  // only the data its samples use
  const keys = new Set(Object.values(checked.doc.samples).map((s) => s.fcsKey))
  const fcs: Record<string, Uint8Array> = {}
  const extra: Record<string, Uint8Array> = {}
  for (const [path, data] of Object.entries(files)) {
    if (path.startsWith('fcs/') && keys.has(path.slice(4))) fcs[path.slice(4)] = data
    else if ([...bundleParts.keys()].some((p) => path.startsWith(p))) extra[path] = data
  }
  return { ...checked, fcs, extra, projectExtras: projectValues }
}

/** Store a checked bundle's FCS files (then its registered parts). */
export async function storeBundle(b: Bundle): Promise<void> {
  for (const [key, data] of Object.entries(b.fcs)) await saveFcs(key, data)
  for (const p of bundleParts.values()) {
    const mine: Record<string, Uint8Array> = {}
    for (const [path, data] of Object.entries(b.extra ?? {}))
      if (path.startsWith(p.prefix)) mine[path.slice(p.prefix.length)] = data
    if (Object.keys(mine).length) await p.store(mine, b.doc).catch(() => {})
  }
  for (const [k, v] of Object.entries(b.projectExtras ?? {})) {
    try {
      projectExtras.get(k)?.read(v, b.doc)
    } catch {
      // a damaged extra never blocks opening the project
    }
  }
}

export async function importBundle(bytes: Uint8Array): Promise<WorkspaceDoc> {
  const b = readBundle(bytes)
  await storeBundle(b)
  return b.doc
}

/**
 * A project file of a document that may be damaged (a quarantined autosave, a project the app
 * could not show), exactly as stored, with whatever FCS data it names.
 */
export async function exportRawBundle(raw: unknown): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {
    'project.json': strToU8(JSON.stringify(raw ?? null)),
  }
  for (const key of docFcsKeys(raw)) {
    const bytes = await loadFcs(key).catch(() => undefined)
    if (bytes) files[`fcs/${key}`] = bytes
  }
  return zipSync(files, { level: 1 })
}

/** `fcsKey`s of a stored document, read defensively (it may be damaged). */
function docFcsKeys(raw: unknown): string[] {
  const samples = (raw as { samples?: unknown } | null)?.samples
  if (typeof samples !== 'object' || samples === null) return []
  const out: string[] = []
  for (const s of Object.values(samples)) {
    const k = (s as { fcsKey?: unknown } | null)?.fcsKey
    if (typeof k === 'string' && k && !k.includes('/')) out.push(k)
  }
  return out
}
