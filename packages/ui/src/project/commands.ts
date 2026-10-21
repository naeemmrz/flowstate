import {
  type AutosaveEntry,
  autosaveFileKey,
  BUNDLE_EXT,
  docsOpenElsewhere,
  exportBundle,
  gatesForSample,
  getStored,
  importBundle,
  newId,
  newWorkspace,
  publishRefs,
  readAutosave,
  saveAutosave,
  setFcsRefSource,
  sweepFcs,
  toEngineGates,
  useWorkspace,
} from '@flowstate/state'
import { getDefaultStore } from 'jotai'
import { commands } from '../commands/registry'
import {
  pendingFcsKeys,
  registerProjectOpener,
  removeSampleFromEngine,
  takeInterruptedImports,
  useRuntime,
} from '../runtime'
import {
  selectedGateAtom,
  selectedGroupAtom,
  selectedPopAtom,
  selectedSampleAtom,
  toastAtom,
} from '../shell/atoms'
import { autosaveRestored } from '../shell/useAutosave'
import { freeStorage } from '../views/workspace/freeStorage'
import { runImport } from '../views/workspace/importFlow'
import { importReportAtom } from '../views/workspace/state'
import { askUnsaved, heldProjectAtom, recentOpenAtom, savePromptAtom } from './dialogs'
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

/** The project was replaced: give it its autosave slot now (a quick reload must bring it back), then free unused data. */
async function afterReplace() {
  try {
    await saveAutosave(useWorkspace.getState().doc)
    await purgeUnusedData()
  } catch {
    // IndexedDB unavailable: nothing stored to free.
  }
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

/** Bring the outgoing project's autosave slot up to date, so it stops holding data it no longer uses. */
async function flushAutosave() {
  await saveAutosave(useWorkspace.getState().doc).catch(() => undefined)
}

export async function newProject() {
  if (!(await confirmReplace())) return
  await flushAutosave()
  await unloadAll()
  useWorkspace.getState().reset(newWorkspace())
  startProject(useWorkspace.getState().doc, null)
  clearProjectUi()
  toast('New project')
  await afterReplace()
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
    await flushAutosave()
    await unloadAll()
    useWorkspace.getState().reset(doc)
    startProject(useWorkspace.getState().doc, picked.file)
    clearProjectUi()
    void rememberRecent(picked.file)
    toast(`Opened ${picked.file.name}`)
    void afterReplace()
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

/**
 * Open an autosaved session ("Open recent", the notice of a tab that started empty). A session
 * open in another tab, or `copy`, opens as a copy with its own id: the two tabs then never share
 * an autosave slot. Its stored FCS files are shared; a sweep keeps them while any slot uses them.
 */
export async function openAutosave(entry: AutosaveEntry, copy = false): Promise<boolean> {
  const src = await readAutosave(entry.docId).catch(() => undefined)
  if (!src) {
    toast('That session is no longer stored')
    return false
  }
  const asCopy = copy || (await docsOpenElsewhere()).has(entry.docId)
  if (!(await confirmReplace())) return false
  await flushAutosave()
  await unloadAll()
  const doc = asCopy ? { ...src, id: newId(), name: `${src.name || 'Untitled'} (copy)` } : src
  useWorkspace.getState().reset(doc)
  let file: ProjectFile | null = null
  if (!asCopy) {
    const meta = await getStored<ProjectFile>(autosaveFileKey(src.id)).catch(() => undefined)
    if (meta?.name) {
      file = { name: meta.name }
      if (meta.path) file.path = meta.path
      if (meta.handle) file.handle = meta.handle
    }
  }
  startProject(useWorkspace.getState().doc, file)
  clearProjectUi()
  store.set(heldProjectAtom, null)
  toast(asCopy ? `Opened a copy of ${src.name || 'Untitled'}` : `Opened ${src.name || 'Untitled'}`)
  await afterReplace()
  return true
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
  const group = doc.groups[sample.groupId]
  // The gate selected in the tree wins over the population drilled into (as for the stats).
  const gate = store.get(selectedGateAtom)
  const pop = gate && group?.gates[gate] ? gate : store.get(selectedPopAtom)
  const popName = pop ? (group?.gates[pop]?.name ?? 'population') : 'all events'
  const fileName = `${safeFileName(`${sample.name} - ${popName}`)}.${format}`
  try {
    const bytes = await engine.exportEvents({
      sample: eid,
      gates: toEngineGates(gatesForSample(doc, sample.id)),
      population: pop,
      format,
      compensated: sample.compensationId !== null,
      file_name: fileName,
    })
    downloadBytes(fileName, bytes)
    toast(`Exported ${popName} as ${format.toUpperCase()}`)
  } catch (e) {
    toast(`Export failed: ${message(e)}`)
  }
}

export async function importFcsDialog() {
  const files = await pickFiles('.fcs,.lmd', true)
  if (files.length > 0) store.set(importReportAtom, await runImport(files))
}

/**
 * Delete stored FCS files (all chunks) that no sample references any more. Removal keeps the
 * bytes so undo works; this runs on start, on New/Open project and from the command palette.
 */
export function purgeUnusedData(): Promise<number> {
  return sweepFcs()
}

/** `fcsKey`s inside a patch value (a sample, the samples map or a whole document). */
function patchKeys(v: unknown, out: Set<string>, depth = 0) {
  if (typeof v !== 'object' || v === null || depth > 3) return
  const k = (v as { fcsKey?: unknown }).fcsKey
  if (typeof k === 'string') return void out.add(k)
  for (const x of Object.values(v)) patchKeys(x, out, depth + 1)
}

/** Every FCS key this tab may still need: samples, undo/redo history and imports in progress. */
function referencedKeys(): Set<string> {
  const { doc, history } = useWorkspace.getState()
  const keys = new Set(Object.values(doc.samples).map((s) => s.fcsKey))
  for (const e of [...history.past, ...history.future])
    for (const p of [...e.patches, ...e.inversePatches]) patchKeys(p.value, keys)
  for (const k of pendingFcsKeys) keys.add(k)
  return keys
}

/** Keep this tab's references published so sweeps in other tabs leave its data alone. */
function shareRefs() {
  setFcsRefSource(referencedKeys)
  const publish = () => void publishRefs().catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  useWorkspace.subscribe((s, prev) => {
    if (s.doc.samples === prev.doc.samples && s.history === prev.history) return
    clearTimeout(timer)
    timer = setTimeout(publish, 300)
  })
  setInterval(publish, 20_000)
  window.addEventListener('pageshow', (e) => e.persisted && publish())
  publish()
}

let registered = false
/** Register once and keep for the session, so the shortcuts work from every view. */
export function ensureProjectCommands() {
  if (registered) return
  registered = true
  registerProjectOpener((file) => openProject({ file: { name: file.name }, data: file }))
  shareRefs()
  // Bytes left by samples removed in an earlier session, or by an import cut short by a reload.
  void autosaveRestored
    .then(() => {
      // files a reload cut off from an import: say so (their bytes are swept below)
      const cut = takeInterruptedImports()
      if (cut.length > 0)
        store.set(importReportAtom, {
          at: Date.now(),
          added: 0,
          failed: [],
          skipped: [],
          duplicates: [],
          warnings: [],
          opened: [],
          interrupted: cut,
        })
      return purgeUnusedData()
    })
    .catch(() => undefined)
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
      run: async () => toast(await freeStorage()),
    },
  ])
}
