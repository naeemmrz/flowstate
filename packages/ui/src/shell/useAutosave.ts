import {
  autosaveFileKey,
  claimDoc,
  clearPendingAutosave,
  getStored,
  loadAutosave,
  newId,
  putStored,
  saveAutosave,
  stashPendingAutosave,
  useWorkspace,
} from '@flowstate/state'
import { getDefaultStore } from 'jotai'
import { useEffect, useRef } from 'react'
import { heldProjectAtom } from '../project/dialogs'
import {
  type ProjectFile,
  stripExt,
  suggestProjectName,
  useProjectFile,
} from '../project/fileState'
import { lastAutosaveAtom, toastAtom } from './atoms'
import { settings } from './settings'

/** The autosaved session's file, whether it had unsaved changes, and its name in Open recent. */
interface AutosaveFile extends ProjectFile {
  dirty: boolean
  label?: string
}

/** The "Last session restored" note goes after this long (ms). */
export const RESTORED_TTL = 3000

let restoredDone: () => void = () => undefined
/** Settles once the last session has been restored (or there was none). */
export const autosaveRestored = new Promise<void>((r) => {
  restoredDone = r
})

function fileMeta(): AutosaveFile {
  const { file, savedDoc } = useProjectFile.getState()
  const doc = useWorkspace.getState().doc
  const dirty = doc !== savedDoc
  const label = file ? stripExt(file.name) : doc.sampleOrder.length ? suggestProjectName(doc) : ''
  return file ? { ...file, dirty, label } : { name: '', dirty, label }
}

/**
 * Hold the lock of the open project. When another tab has it open (the same .flowstate opened
 * twice, a recoverable session picked in both), this tab's project becomes a copy with its own id,
 * so the two never write one autosave slot.
 */
async function claimOpenDoc(): Promise<void> {
  const id = useWorkspace.getState().doc.id
  if (await claimDoc(id).catch(() => true)) return
  if (useWorkspace.getState().doc.id !== id) return
  const fresh = newId()
  useWorkspace.setState((s) => (s.doc.id === id ? { doc: { ...s.doc, id: fresh } } : {}))
  await claimDoc(fresh).catch(() => true)
  getDefaultStore().set(toastAtom, {
    id: Date.now(),
    text: 'This project is open in another tab: this tab has its own copy now',
  })
}

/** Restore the last session on start, then persist the document shortly after every change. */
export function useAutosave(): void {
  const restored = useRef(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true
    void (async () => {
      try {
        const slot = await loadAutosave()
        // The project this tab would open is open in another tab: start empty, offer a copy.
        if (live && slot && 'held' in slot) getDefaultStore().set(heldProjectAtom, slot.held)
        const saved = slot && 'doc' in slot ? slot.doc : undefined
        // This tab's own project comes back even when empty; another tab's only with data.
        if (live && slot && 'doc' in slot && saved && (slot.own || saved.sampleOrder.length > 0)) {
          const meta = await getStored<AutosaveFile>(autosaveFileKey(saved.id)).catch(
            () => undefined,
          )
          useWorkspace.getState().reset(saved)
          let file: ProjectFile | null = null
          if (meta?.name) {
            file = { name: meta.name }
            if (meta.path) file.path = meta.path
            if (meta.handle) file.handle = meta.handle
          }
          const doc = useWorkspace.getState().doc
          useProjectFile.setState({
            file,
            savedDoc: meta && !meta.dirty ? doc : null,
            prompted: true,
          })
          // With startup = ask the Welcome back dialog says it instead.
          if (doc.sampleOrder.length > 0 && settings().startup !== 'ask')
            // short and brief: it must not sit over the results the user came back to
            getDefaultStore().set(toastAtom, {
              id: Date.now(),
              text: 'Last session restored',
              ttl: RESTORED_TTL,
            })
        }
      } catch {
        // IndexedDB unavailable (private window): run without persistence.
      }
      restored.current = true
      if (live) {
        void claimOpenDoc()
        restoredDone()
      }
    })()
    let pending = false
    let lastWrite = 0
    let lastStash = 0
    let stashCost = 0
    let stashTimer: ReturnType<typeof setTimeout> | undefined
    // Synchronous copy (localStorage) of the newest document, so an edit survives a tab or
    // browser closed before the IndexedDB write is due or has finished.
    const stash = () => {
      clearTimeout(stashTimer)
      stashTimer = undefined
      const t = performance.now()
      stashPendingAutosave(useWorkspace.getState().doc)
      lastStash = Date.now()
      stashCost = performance.now() - t
    }
    // Every command is stashed in the same tick while that is cheap (a few ms); a drag or typing
    // run (several commands in one undo step) on a big document at most every 150 ms.
    const stashSoon = () => {
      const merged = useWorkspace.getState().history.past.at(-1)?.coalesce
      if (merged && stashCost > 4 && Date.now() - lastStash < 150)
        stashTimer ??= setTimeout(stash, 150)
      else stash()
    }
    const write = () => {
      clearTimeout(timer)
      timer = undefined
      pending = false
      lastWrite = Date.now()
      const doc = useWorkspace.getState().doc
      const meta = fileMeta()
      void saveAutosave(doc, meta.path)
        .then(() => {
          if (!pending) {
            clearTimeout(stashTimer)
            stashTimer = undefined
            clearPendingAutosave(doc.id)
          }
          getDefaultStore().set(lastAutosaveAtom, Date.now())
        })
        .catch(() => undefined)
      void putStored(autosaveFileKey(doc.id), meta).catch(() => undefined)
    }
    // Write at once after a quiet spell, otherwise at most once per autosave interval (drags and
    // typing coalesce), so the window in which an edit exists only in memory stays short.
    const schedule = () => {
      if (!restored.current) return
      pending = true
      stashSoon()
      const wait = settings().autosaveMs - (Date.now() - lastWrite)
      if (wait <= 0) write()
      else if (timer === undefined) timer = setTimeout(write, wait)
    }
    // Leaving the page with an unwritten edit: keep a synchronous copy, then try the normal save.
    const flush = () => {
      if (!pending || !restored.current) return
      stash()
      write()
    }
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    window.addEventListener('beforeunload', flush)
    document.addEventListener('visibilitychange', onHide)
    const offDoc = useWorkspace.subscribe((s, prev) => {
      if (s.doc === prev.doc) return
      schedule()
      // work started in this tab: the "open in another tab" notice has served (Open recent has it)
      if (restored.current && getDefaultStore().get(heldProjectAtom))
        getDefaultStore().set(heldProjectAtom, null)
    })
    // Saving or opening changes the file association without touching the document.
    const offFile = useProjectFile.subscribe(schedule)
    // A project opened here (new, open, recent) is claimed for this tab.
    const offId = useWorkspace.subscribe((s, prev) => {
      if (restored.current && s.doc.id !== prev.doc.id) void claimOpenDoc()
    })
    return () => {
      live = false
      offId()
      offDoc()
      offFile()
      clearTimeout(timer)
      clearTimeout(stashTimer)
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('beforeunload', flush)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [])
}
