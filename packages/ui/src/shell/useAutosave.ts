import { loadAutosave, saveAutosave, useWorkspace } from '@flowstate/state'
import { useEffect, useRef } from 'react'
import { settings } from './settings'

/** Restore the last session on start, then persist the document shortly after every change. */
export function useAutosave(): void {
  const restored = useRef(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true
    void (async () => {
      try {
        const saved = await loadAutosave()
        if (live && saved && saved.sampleOrder.length > 0) useWorkspace.getState().reset(saved)
      } catch {
        // IndexedDB unavailable (private window): run without persistence.
      }
      restored.current = true
    })()
    const unsub = useWorkspace.subscribe((s, prev) => {
      if (!restored.current || s.doc === prev.doc) return
      clearTimeout(timer)
      timer = setTimeout(
        () => void saveAutosave(s.doc).catch(() => undefined),
        settings().autosaveMs,
      )
    })
    return () => {
      live = false
      unsub()
      clearTimeout(timer)
    }
  }, [])
}
