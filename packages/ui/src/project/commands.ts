import {
  type AutosaveEntry,
  autosaveFileKey,
  BUNDLE_EXT,
  docsOpenElsewhere,
  exportBundle,
  exportRawBundle,
  fcsSource,
  gatesForSample,
  getStored,
  newId,
  newWorkspace,
  pauseAutosave,
  publishRefs,
  quarantineAutosave,
  readAutosave,
  readBundle,
  saveAutosave,
  setFcsRefSource,
  storeBundle,
  sweepFcs,
  toEngineGates,
  useWorkspace,
  type WorkspaceDoc,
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
import { nameList } from '../views/workspace/MemoryPrompt'
import { importReportAtom, wsSelectionAtom } from '../views/workspace/state'
import { wspImportAtom } from '../views/workspace/wspState'
import {
  askUnsaved,
  heldProjectAtom,
  projectNotesAtom,
  recentOpenAtom,
  savePromptAtom,
} from './dialogs'
import { downloadBytes, inTauri, pickFiles, safeFileName } from './download'
import './presets'
import { dataCutOff } from './dataEnd'
import {
  baseName,
  hasLocation,
  isDirty,
  markSaved,
  type ProjectFile,
  projectName,
  startProject,
  stripExt,
  suggestProjectName,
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

/** Samples whose FCS data is not in the project store, or is shorter than its header promises. */
async function damagedSamples(doc: WorkspaceDoc): Promise<{ missing: string[]; cut: string[] }> {
  const missing: string[] = []
  const cut: string[] = []
  for (const id of doc.sampleOrder) {
    const s = doc.samples[id]
    if (!s) continue
    const src = await fcsSource(s.fcsKey).catch(() => undefined)
    if (!src) {
      missing.push(s.name)
      continue
    }
    try {
      // header: DATA segment begin/end offsets at bytes 26-41 (0 when they live in the text)
      const h = new TextDecoder().decode(await src.read(0, Math.min(58, src.size)))
      if (dataCutOff(h, src.size)) cut.push(s.name)
    } catch {
      cut.push(s.name)
    }
  }
  return { missing, cut }
}

/** After opening: a warning toast naming samples without (or with cut-off) data, with a way to import them again. */
async function warnMissing(doc: WorkspaceDoc, opened: string): Promise<boolean> {
  const { missing, cut } = await damagedSamples(doc)
  const names = [...missing, ...cut]
  if (names.length === 0) return false
  const what =
    cut.length === 0
      ? `the FCS data of ${missing.length === 1 ? '1 sample is' : `${missing.length} samples are`} missing`
      : missing.length === 0
        ? `the FCS data of ${cut.length === 1 ? '1 sample is' : `${cut.length} samples are`} cut off (the file is shorter than its header says)`
        : `the FCS data of ${names.length} samples is missing or cut off`
  store.set(toastAtom, {
    id: Date.now(),
    text: `${opened}, but ${what}: ${nameList(names, 3)}. Import the files again to restore them.`,
    action: { label: 'Import files…', run: () => void importFcsDialog() },
  })
  return true
}

/** Selections and prompts that belonged to the previous project. */
function clearProjectUi() {
  store.set(importReportAtom, null)
  // a FlowJo import panel (review or verification) belongs to the project it was opened in
  store.set(wspImportAtom, null)
  store.set(wsSelectionAtom, [])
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
  // a project never saved to a file is named by its first sample too, so the question says which
  const name = projectName(fs.file, doc)
  const first = doc.sampleOrder[0] ? doc.samples[doc.sampleOrder[0]]?.name : undefined
  const choice = await askUnsaved(
    !fs.file && first && /^untitled$/i.test(name) ? `${name} (${first})` : name,
  )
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

/**
 * Open a project (asks which when `src` is omitted, after offering to save unsaved changes). The
 * file is read and checked before anything is replaced: one that cannot be opened is refused and
 * the open project stays. A given file (drop, recent) is checked before the save question.
 */
export async function openProject(src?: OpenSource): Promise<boolean> {
  // asking which file: offer to save first, as any Open does
  if (!src && !(await confirmReplace())) return false
  let picked: OpenSource | null = src ?? null
  try {
    picked ??= await chooseOpenSource()
  } catch (e) {
    toast(`Could not open: ${message(e)}`)
    return false
  }
  if (!picked) return false
  const name = picked.file.name
  let bundle: ReturnType<typeof readBundle>
  try {
    bundle = readBundle(await readSource(picked))
  } catch (e) {
    const m = message(e)
    toast(
      `Could not open ${name}. ${/[.!?]$/.test(m) ? m : `${m}.`} Your current project is unchanged.`,
    )
    return false
  }
  if (src && !(await confirmReplace())) return false
  try {
    await storeBundle(bundle)
    await flushAutosave()
    await unloadAll()
    useWorkspace.getState().reset(bundle.doc)
    startProject(useWorkspace.getState().doc, picked.file)
    clearProjectUi()
    void rememberRecent(picked.file)
    const repaired = bundle.notes.length > 0
    const opened = repaired ? `Opened ${name}, with repairs` : `Opened ${name}`
    if (repaired) store.set(projectNotesAtom, { name, notes: bundle.notes })
    if (!(await warnMissing(bundle.doc, opened)))
      toast(
        repaired ? `${opened}: ${bundle.notes[0]}${bundle.notes.length > 1 ? ' …' : ''}` : opened,
      )
    void afterReplace()
    return true
  } catch (e) {
    toast(`Could not open ${name}: ${storageMessage(message(e))}`)
    return false
  }
}

/** Storage failures in words (the raw text follows in brackets). */
export function storageMessage(msg: string): string {
  if (/quota|AbortError|transaction was aborted|UnknownError/i.test(msg))
    return `The browser has no room left to store this data: free disk space or remove samples (${msg})`
  return msg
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
  let src: Awaited<ReturnType<typeof readAutosave>>
  try {
    src = await readAutosave(entry.docId)
  } catch (e) {
    // set aside: Open recent lists it under damaged sessions
    toast(`That session cannot be opened. ${message(e)} It is listed under damaged sessions.`)
    return false
  }
  if (!src) {
    toast('That session is no longer stored')
    return false
  }
  const asCopy = copy || (await docsOpenElsewhere()).has(entry.docId)
  if (!(await confirmReplace())) return false
  await flushAutosave()
  await unloadAll()
  // named as Open recent lists it: its file, else its group or first sample
  const meta0 = await getStored<ProjectFile>(autosaveFileKey(src.id)).catch(() => undefined)
  const own = src.name && src.name !== 'Untitled' ? src.name : ''
  const title = meta0?.name ? stripExt(meta0.name) : own || suggestProjectName(src)
  const doc = asCopy ? { ...src, id: newId(), name: `${own || title} (copy)` } : src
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
  const opened = asCopy ? `Opened a copy of ${title}` : `Opened ${title}`
  if (!(await warnMissing(doc, opened))) toast(opened)
  await afterReplace()
  return true
}

/**
 * After the app failed to show the open project: set it aside as damaged (its slot too), and
 * start a new project. Autosave resumes for the new one.
 */
export async function recoverWithNewProject(reason: string): Promise<void> {
  const doc = useWorkspace.getState().doc
  await quarantineAutosave(doc.id, doc, reason).catch(() => undefined)
  await unloadAll().catch(() => undefined)
  useWorkspace.getState().reset(newWorkspace())
  startProject(useWorkspace.getState().doc, null)
  clearProjectUi()
  store.set(projectNotesAtom, null)
  pauseAutosave(false)
  await afterReplace()
}

/** Download a document as it is (it may be damaged), with the FCS data it names. */
export async function downloadRaw(raw: unknown, name: string): Promise<void> {
  const bytes = await exportRawBundle(raw)
  downloadBytes(
    `${safeFileName(name || 'Untitled')} (damaged)${BUNDLE_EXT}`,
    bytes,
    'application/zip',
  )
}

/** Open a `.flowstate` file given by path (double-click, second launch). */
export const openPath = (path: string) => openProject({ file: { name: baseName(path), path } })

/**
 * Ask where to save. A picker the browser refuses (no gesture, blocked, headless) is the same as
 * no picker: undefined, so the project is downloaded instead. Null only when the user cancelled.
 */
async function pickTarget(
  suggested: string,
  cur: ProjectFile | null,
  auto: boolean,
  why?: string,
): Promise<ProjectFile | null | undefined> {
  const t0 = Date.now()
  // never silent: where the browser shows no dialog (headless, blocked) this is all the user sees
  if (why) toast(`${why}: choose where to save it`)
  else if (!auto && !inTauri()) toast(`Choose where to save “${suggested}”…`)
  try {
    const chosen = await chooseSaveTarget(suggested, cur)
    // a picker that "cancels" before anyone could have seen it never opened (headless)
    return chosen === null && !auto && !inTauri() && Date.now() - t0 < 250 ? undefined : chosen
  } catch (e) {
    if (inTauri() || auto) throw e
    return undefined
  }
}

/**
 * Save to the project's file; the first time, or with `as`, ask where. Browsers without the
 * File System Access API download instead. Resolves true once the project is on disk.
 */
export async function saveProject(as = false, auto = false): Promise<boolean> {
  // One save at a time: a second one (Ctrl+S during the first save of a new project) waits, then
  // saves to the file the first one chose instead of asking again.
  const before = saving
  const fileBefore = useProjectFile.getState().file
  const run = (async () => {
    await before?.catch(() => false)
    // the first-save prompt queued behind a save that has just saved the project: nothing to ask
    if (auto && before && useProjectFile.getState().file !== fileBefore) return true
    return saveOnce(as, auto)
  })()
  saving = run
  try {
    return await run
  } finally {
    if (saving === run) saving = null
  }
}

let saving: Promise<boolean> | null = null

async function saveOnce(as: boolean, auto: boolean): Promise<boolean> {
  const doc = useWorkspace.getState().doc
  const cur = useProjectFile.getState().file
  const suggested = cur?.name ?? `${safeFileName(suggestProjectName(doc))}${BUNDLE_EXT}`
  try {
    // Pick (or re-permit) the target before the slow export, while the key press still counts as a gesture.
    let target: ProjectFile | undefined =
      cur && hasLocation(cur) && !as && (await canWrite(cur)) ? cur : undefined
    // The project's file was moved, renamed or deleted since: Save as, not a failure (and not a
    // copy quietly written back where the file used to be).
    let why: string | undefined
    if (target && !(await fileExists(target))) {
      why = `${target.name} was moved or deleted`
      target = undefined
    }
    if (!target) {
      const chosen = await pickTarget(suggested, cur, auto, why)
      if (chosen === null) {
        if (!auto) toast('Nothing saved')
        return false
      }
      target = chosen
    }
    // files still importing would be left out: save once the import has finished
    if (useRuntime.getState().importing > 0) {
      toast('Saving after import…')
      await importsDone()
    }
    const saved = useWorkspace.getState().doc
    const bytes = await exportBundle(saved)
    if (target) {
      try {
        await writeTarget(target, bytes)
      } catch (e) {
        // the file (or its folder) went away or became read-only while saving: Save as instead
        if (target !== cur) throw e
        const chosen = await pickTarget(
          suggested,
          cur,
          auto,
          `${target.name} could not be written (${message(e)})`,
        )
        if (chosen === null) {
          if (!auto) toast('Nothing saved')
          return false
        }
        target = chosen
        if (target) await writeTarget(target, bytes)
        else downloadBytes(suggested, bytes, 'application/zip')
      }
    } else downloadBytes(suggested, bytes, 'application/zip')
    const file = target ?? { name: suggested }
    markSaved(saved, file)
    store.set(savePromptAtom, false)
    void rememberRecent(file)
    toast(target ? `Saved ${file.name}` : `Saved a copy to Downloads (${file.name})`)
    return true
  } catch (e) {
    toast(`Save failed: ${message(e)}`)
    return false
  }
}

/** Resolves when no import is running. */
function importsDone(): Promise<void> {
  return new Promise((resolve) => {
    const off = useRuntime.subscribe((s) => {
      if (s.importing > 0) return
      off()
      resolve()
    })
    if (useRuntime.getState().importing === 0) {
      off()
      resolve()
    }
  })
}

/** Data just arrived in a project that has never been saved: ask where to keep it (once). */
export async function promptFirstSave() {
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } })
    .userActivation
  // The browser picker needs a fresh user gesture; otherwise offer a button instead of forcing a download.
  if (inTauri() || (hasFsAccess() && activation?.isActive)) {
    if (await saveProject(true, true)) return
    if (inTauri()) return
  }
  store.set(savePromptAtom, true)
}

export async function exportPopulation(
  format: 'fcs' | 'csv',
  opts: { timeAsTicks?: boolean } = {},
) {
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
      ...(opts.timeAsTicks ? { time_as_ticks: true } : {}),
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
    .then(async () => {
      // files a reload cut off from an import: say so (their bytes are swept below)
      const cut = await takeInterruptedImports()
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
      id: 'project.exportCsvTicks',
      title: 'Export selected population as CSV (Time as ticks)',
      group: 'Workspace',
      run: () => exportPopulation('csv', { timeAsTicks: true }),
    },
    {
      id: 'project.purge',
      title: 'Free storage used by removed samples',
      group: 'Workspace',
      run: async () => toast(await freeStorage()),
    },
  ])
}
