import { getStored, loadAutosave, putStored, saveAutosave, useWorkspace } from '@flowstate/state'
import { useEffect, useRef } from 'react'
import { type ProjectFile, useProjectFile } from '../project/fileState'
import { settings } from './settings'

/** The autosaved session's file and whether it had unsaved changes. */
interface AutosaveFile extends ProjectFile {
  dirty: boolean
}
const FILE_KEY = 'autosave-file'

let restoredDone: () => void = () => undefined
/** Settles once the last session has been restored (or there was none). */
export const autosaveRestored = new Promise<void>((r) => {
  restoredDone = r
})

function fileMeta(): AutosaveFile {
  const { file, savedDoc } = useProjectFile.getState()
  const dirty = useWorkspace.getState().doc !== savedDoc
  return file ? { ...file, dirty } : { name: '', dirty }
}

/** Restore the last session on start, then persist the document shortly after every change. */
export function useAutosave(): void {
  const restored = useRef(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true
    void (async () => {
      try {
        const saved = await loadAutosave()
        if (live && saved && saved.sampleOrder.length > 0) {
          const meta = await getStored<AutosaveFile>(FILE_KEY).catch(() => undefined)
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
        }
      } catch {
        // IndexedDB unavailable (private window): run without persistence.
      }
      restored.current = true
      if (live) restoredDone()
    })()
    const schedule = () => {
      if (!restored.current) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        void saveAutosave(useWorkspace.getState().doc).catch(() => undefined)
        void putStored(FILE_KEY, fileMeta()).catch(() => undefined)
      }, settings().autosaveMs)
    }
    const offDoc = useWorkspace.subscribe((s, prev) => {
      if (s.doc !== prev.doc) schedule()
    })
    // Saving or opening changes the file association without touching the document.
    const offFile = useProjectFile.subscribe(schedule)
    return () => {
      live = false
      offDoc()
      offFile()
      clearTimeout(timer)
    }
  }, [])
}
