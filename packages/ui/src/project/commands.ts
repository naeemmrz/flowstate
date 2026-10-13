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
import { selectedPopAtom, selectedSampleAtom, toastAtom } from '../shell/atoms'
import { runImport } from '../views/workspace/importFlow'
import { importReportAtom } from '../views/workspace/state'
import { downloadBytes, pickFiles, safeFileName } from './download'

const store = getDefaultStore()
const toast = (text: string) => store.set(toastAtom, { id: Date.now(), text })
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function unloadAll() {
  const ids = Object.keys(useRuntime.getState().engineIds)
  await Promise.all(ids.map((id) => removeSampleFromEngine(id)))
}

export async function newProject() {
  await unloadAll()
  useWorkspace.getState().reset(newWorkspace())
  store.set(selectedSampleAtom, null)
  toast('New project')
}

export async function openProject(file?: File) {
  const f = file ?? (await pickFiles(BUNDLE_EXT, false))[0]
  if (!f) return
  try {
    const doc = await importBundle(new Uint8Array(await f.arrayBuffer()))
    await unloadAll()
    useWorkspace.getState().reset(doc)
    store.set(selectedSampleAtom, null)
    toast(`Opened ${doc.name}`)
  } catch (e) {
    toast(`Could not open ${f.name}: ${message(e)}`)
  }
}

export async function saveProject() {
  try {
    const doc = useWorkspace.getState().doc
    downloadBytes(
      `${safeFileName(doc.name)}${BUNDLE_EXT}`,
      await exportBundle(doc),
      'application/zip',
    )
    toast('Project saved')
  } catch (e) {
    toast(`Save failed: ${message(e)}`)
  }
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
      run: () => openProject(),
    },
    {
      id: 'project.save',
      title: 'Save project (.flowstate)',
      group: 'Workspace',
      shortcut: 'mod+s',
      run: () => saveProject(),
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
