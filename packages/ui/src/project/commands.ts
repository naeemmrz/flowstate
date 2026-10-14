import {
  BUNDLE_EXT,
  exportBundle,
  gatesForSample,
  importBundle,
  newWorkspace,
  toEngineGates,
  useWorkspace,
} from '@flowstate/state'
import { openDB } from 'idb'
import { getDefaultStore } from 'jotai'
import { commands } from '../commands/registry'
import { removeSampleFromEngine, useRuntime } from '../runtime'
import { selectedGroupAtom, selectedPopAtom, selectedSampleAtom, toastAtom } from '../shell/atoms'
import { runImport } from '../views/workspace/importFlow'
import { importReportAtom } from '../views/workspace/state'
import { askUnsaved, recentOpenAtom, savePromptAtom } from './dialogs'
import { downloadBytes, inTauri, pickFiles, safeFileName } from './download'
import {
  baseName,
  hasLocation,
  isDirty,
  markSaved,
  type ProjectFile,
  projectName,
  startProject,
  useProjectFile,
} from './fileState'
import {
  canWrite,
  chooseOpenSource,
  chooseSaveTarget,
  fileExists,
  hasFsAccess,
  type OpenSource,
  readSource,
  writeTarget,
} from './files'
import { markMissing, rememberRecent } from './recent'

const store = getDefaultStore()
const toast = (text: string) => store.set(toastAtom, { id: Date.now(), text })
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function unloadAll() {
  const ids = Object.keys(useRuntime.getState().engineIds)
  await Promise.all(ids.map((id) => removeSampleFromEngine(id)))
}

/** Selections and prompts that belonged to the previous project. */
function clearProjectUi() {
  store.set(selectedSampleAtom, null)
  store.set(selectedGroupAtom, null)
  store.set(savePromptAtom, false)
}

/** Before replacing the open project: offer to save unsaved changes. False = stay. */
export async function confirmReplace(): Promise<boolean> {
  const { doc } = useWorkspace.getState()
  const fs = useProjectFile.getState()
  if (!isDirty(doc, fs)) return true
  const choice = await askUnsaved(projectName(fs.file, doc))
  if (choice === 'cancel') return false
  return choice === 'discard' || saveProject()
}

export async function newProject() {
  if (!(await confirmReplace())) return
  await unloadAll()
  useWorkspace.getState().reset(newWorkspace())
  startProject(useWorkspace.getState().doc, null)
  clearProjectUi()
  toast('New project')
}

/** Open a project (asks which when `src` is omitted), after offering to save the current one. */
export async function openProject(src?: OpenSource): Promise<boolean> {
  if (!(await confirmReplace())) return false
  let picked: OpenSource | null = src ?? null
  try {
    picked ??= await chooseOpenSource()
  } catch (e) {
    toast(`Could not open: ${message(e)}`)
    return false
  }
  if (!picked) return false
  try {
    const doc = await importBundle(await readSource(picked))
    await unloadAll()
    useWorkspace.getState().reset(doc)
    startProject(useWorkspace.getState().doc, picked.file)
    clearProjectUi()
    void rememberRecent(picked.file)
    toast(`Opened ${picked.file.name}`)
    return true
  } catch (e) {
    toast(`Could not open ${picked.file.name}: ${message(e)}`)
    return false
  }
}

/** Reopen a recent project; a vanished file is flagged in the list. */
export async function openRecent(file: ProjectFile): Promise<boolean> {
  if (!(await fileExists(file))) {
    markMissing(file)
    toast(`${file.name} is missing`)
    return false
  }
  return openProject({ file })
}

/** Open a `.flowstate` file given by path (double-click, second launch). */
export const openPath = (path: string) => openProject({ file: { name: baseName(path), path } })

/**
 * Save to the project's file; the first time, or with `as`, ask where. Browsers without the
 * File System Access API download instead. Resolves true once the project is on disk.
 */
export async function saveProject(as = false): Promise<boolean> {
  const doc = useWorkspace.getState().doc
  const cur = useProjectFile.getState().file
  const suggested = cur?.name ?? `${safeFileName(doc.name)}${BUNDLE_EXT}`
  try {
    // Pick (or re-permit) the target before the slow export, while the key press still counts as a gesture.
    let target: ProjectFile | undefined =
      cur && hasLocation(cur) && !as && (await canWrite(cur)) ? cur : undefined
    if (!target) {
      const chosen = await chooseSaveTarget(suggested, cur)
      if (chosen === null) return false
      target = chosen
    }
    const bytes = await exportBundle(doc)
    if (target) await writeTarget(target, bytes)
    else downloadBytes(suggested, bytes, 'application/zip')
    const file = target ?? { name: suggested }
    markSaved(doc, file)
    store.set(savePromptAtom, false)
    void rememberRecent(file)
    toast(`Saved ${file.name}`)
    return true
  } catch (e) {
    toast(`Save failed: ${message(e)}`)
    return false
  }
}

/** Data just arrived in a project that has never been saved: ask where to keep it (once). */
export async function promptFirstSave() {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } })
    .userActivation
  // The browser picker needs a fresh user gesture; otherwise offer a button instead of forcing a download.
  if (inTauri() || (hasFsAccess() && activation?.isActive)) {
    if (await saveProject(true)) return
    if (inTauri()) return
  }
  store.set(savePromptAtom, true)
}

export async function exportPopulation(format: 'fcs' | 'csv') {
  const { engine, engineIds } = useRuntime.getState()
  const sampleId = store.get(selectedSampleAtom)
  const doc = useWorkspace.getState().doc
  const sample = sampleId ? doc.samples[sampleId] : undefined
  const eid = sampleId ? engineIds[sampleId] : undefined
  if (!engine || !sample || !eid) return toast('Select a loaded sample to export')
  const pop = store.get(selectedPopAtom)
  const group = doc.groups[sample.groupId]
  const popName = pop ? (group?.gates[pop]?.name ?? 'population') : 'all events'
  try {
    const bytes = await engine.exportEvents({
      sample: eid,
      gates: toEngineGates(gatesForSample(doc, sample.id)),
      population: pop,
      format,
      compensated: sample.compensationId !== null,
    })
    downloadBytes(`${safeFileName(`${sample.name} - ${popName}`)}.${format}`, bytes)
    toast(`Exported ${popName} as ${format.toUpperCase()}`)
  } catch (e) {
    toast(`Export failed: ${message(e)}`)
  }
}

export async function importFcsDialog() {
  const files = await pickFiles('.fcs,.lmd', true)
  if (files.length > 0) store.set(importReportAtom, await runImport(files))
}

/** Delete stored FCS bytes that no sample references any more (removal keeps bytes so undo works). */
export async function purgeUnusedData(): Promise<number> {
  const db = await openDB('flowstate', 1)
  const used = new Set(Object.values(useWorkspace.getState().doc.samples).map((s) => s.fcsKey))
  let n = 0
  for (const key of await db.getAllKeys('fcs')) {
    if (!used.has(String(key))) {
      await db.delete('fcs', key)
      n++
    }
  }
  return n
}

let registered = false
/** Register once and keep for the session, so the shortcuts work from every view. */
export function ensureProjectCommands() {
  if (registered) return
  registered = true
  commands.registerAll([
    { id: 'project.new', title: 'New project', group: 'Workspace', run: () => newProject() },
    {
      id: 'project.open',
      title: 'Open project…',
      group: 'Workspace',
      shortcut: 'mod+o',
      run: () => void openProject(),
    },
    {
      id: 'project.recent',
      title: 'Open recent…',
      group: 'Workspace',
      run: () => store.set(recentOpenAtom, true),
    },
    {
      id: 'project.save',
      title: 'Save project (.flowstate)',
      group: 'Workspace',
      shortcut: 'mod+s',
      run: () => void saveProject(),
    },
    {
      id: 'project.saveAs',
      title: 'Save project as…',
      group: 'Workspace',
      shortcut: 'mod+shift+s',
      run: () => void saveProject(true),
    },
    {
      id: 'project.import',
      title: 'Import FCS files…',
      group: 'Workspace',
      run: () => importFcsDialog(),
    },
    {
      id: 'project.exportFcs',
      title: 'Export selected population as FCS',
      group: 'Workspace',
      shortcut: 'mod+shift+e',
      run: () => exportPopulation('fcs'),
    },
    {
      id: 'project.exportCsv',
      title: 'Export selected population as CSV',
      group: 'Workspace',
      run: () => exportPopulation('csv'),
    },
    {
      id: 'project.purge',
      title: 'Free storage used by removed samples',
      group: 'Workspace',
      run: async () => toast(`Freed ${await purgeUnusedData()} stored file(s)`),
    },
  ])
}
