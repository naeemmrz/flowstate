import { getStored, putStored } from '@flowstate/state'
import { create } from 'zustand'
import { inTauri } from './download'
import type { ProjectFile } from './fileState'
import { fileExists, hasFsAccess } from './files'

export interface RecentEntry extends ProjectFile {
  /** Last opened or saved (ms). */
  at: number
}

export const MAX_RECENT = 8

/** Identity of a recent entry: its path (case-insensitive on Windows-style paths) or, for handles, its name. */
export const recentKey = (f: ProjectFile) =>
  f.path ? (f.path.includes('\\') ? f.path.toLowerCase() : f.path) : `handle:${f.name}`

/** Move `file` to the front, dropping its older entry and anything past `max`. */
export function addRecent(
  list: RecentEntry[],
  file: ProjectFile,
  at = Date.now(),
  max = MAX_RECENT,
): RecentEntry[] {
  const key = recentKey(file)
  const entry: RecentEntry = { name: file.name, at }
  if (file.path) entry.path = file.path
  if (file.handle) entry.handle = file.handle
  return [entry, ...list.filter((e) => recentKey(e) !== key)].slice(0, max)
}

export const removeRecent = (list: RecentEntry[], file: ProjectFile) =>
  list.filter((e) => recentKey(e) !== recentKey(file))

/** Only entries the app can reopen are worth listing. */
export const reopenable = (e: ProjectFile) => !!(e.path || e.handle)

const LS_KEY = 'fs.recent'
const IDB_KEY = 'recent'

// Desktop keeps paths in localStorage; Chromium keeps file handles in IndexedDB (they don't serialise to JSON).
async function read(): Promise<RecentEntry[]> {
  try {
    if (inTauri()) return JSON.parse(localStorage.getItem(LS_KEY) ?? '[]') as RecentEntry[]
    if (hasFsAccess()) return (await getStored<RecentEntry[]>(IDB_KEY)) ?? []
  } catch {
    /* storage unavailable */
  }
  return []
}

async function write(list: RecentEntry[]): Promise<void> {
  try {
    if (inTauri()) localStorage.setItem(LS_KEY, JSON.stringify(list))
    else if (hasFsAccess()) await putStored(IDB_KEY, list)
  } catch {
    /* storage unavailable */
  }
}

interface RecentState {
  list: RecentEntry[]
  /** Keys of entries whose file is gone. */
  missing: string[]
}

export const useRecent = create<RecentState>(() => ({ list: [], missing: [] }))

async function commit(list: RecentEntry[]) {
  useRecent.setState({ list })
  await write(list)
}

/** Load the list and check which files still exist. */
export async function loadRecent(): Promise<void> {
  const list = (await read()).filter(reopenable)
  useRecent.setState({ list })
  const gone = await Promise.all(list.map(async (e) => !(await fileExists(e))))
  useRecent.setState({ missing: list.filter((_, i) => gone[i]).map(recentKey) })
}

export async function rememberRecent(file: ProjectFile): Promise<void> {
  if (!reopenable(file)) return
  const key = recentKey(file)
  useRecent.setState((s) => ({ missing: s.missing.filter((k) => k !== key) }))
  await commit(addRecent(useRecent.getState().list, file))
}

export async function forgetRecent(file: ProjectFile): Promise<void> {
  await commit(removeRecent(useRecent.getState().list, file))
}

export function markMissing(file: ProjectFile) {
  const key = recentKey(file)
  useRecent.setState((s) => ({
    missing: s.missing.includes(key) ? s.missing : [...s.missing, key],
  }))
}
