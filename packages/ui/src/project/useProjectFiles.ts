import { BUNDLE_EXT, useWorkspace } from '@flowstate/state'
import { useEffect } from 'react'
import { useRuntime } from '../runtime'
import { autosaveRestored } from '../shell/useAutosave'
import { inTabFrame } from '../tabs/frame'
import {
  confirmReplace,
  ensureProjectCommands,
  openPath,
  openProject,
  promptFirstSave,
} from './commands'
import { inTauri } from './download'
import {
  hasLocation,
  type ProjectFile,
  projectName,
  useDirty,
  useProjectFile,
  windowTitle,
} from './fileState'
import { loadRecent } from './recent'

const isProjectName = (name: string) => name.toLowerCase().endsWith(BUNDLE_EXT)

/** Resolves once no import is running. */
const afterImport = () =>
  new Promise<void>((resolve) => {
    if (useRuntime.getState().importing === 0) return void setTimeout(resolve, 0)
    const off = useRuntime.subscribe((s) => {
      if (s.importing > 0) return
      off()
      resolve()
    })
  })

/** A dropped `.flowstate` opens like File ▸ Open; other drops fall through to the views. */
function onDrop(e: DragEvent) {
  const items = Array.from(e.dataTransfer?.items ?? []).filter((i) => i.kind === 'file')
  const item = items.find((i) => isProjectName(i.getAsFile()?.name ?? ''))
  const data = item?.getAsFile()
  if (!item || !data) return
  e.preventDefault()
  e.stopPropagation()
  // Chromium can hand out a writable handle for the dropped file; it must be requested synchronously.
  const handle = inTauri()
    ? undefined
    : (
        item as DataTransferItem & {
          getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>
        }
      ).getAsFileSystemHandle?.()
  void (async () => {
    const h = await handle?.catch(() => null)
    const file: ProjectFile = { name: data.name }
    if (h?.kind === 'file') file.handle = h as FileSystemFileHandle
    await openProject({ file, data })
  })()
}

// Files dropped outside a drop zone must not navigate the page away.
const onDragOver = (e: DragEvent) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
}
const onDropFallback = (e: DragEvent) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
}

/** Project files: shortcuts, window title, `.flowstate` drops, first-save prompt, desktop launch/close. */
export function useProjectFiles(): void {
  useEffect(() => {
    ensureProjectCommands()
    void loadRecent()
  }, [])

  const dirty = useDirty()
  const file = useProjectFile((s) => s.file)
  const doc = useWorkspace((s) => s.doc)
  const name = projectName(file, doc)
  useEffect(() => {
    const t = windowTitle(name, dirty)
    document.title = t
    // in one of FlowState's tabs the host sets the window title (from the tab in front)
    if (inTauri() && !inTabFrame())
      void import('@tauri-apps/api/window')
        .then((m) => m.getCurrentWindow().setTitle(t))
        .catch(() => undefined)
  }, [name, dirty])

  useEffect(() => {
    window.addEventListener('drop', onDrop, true)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDropFallback)
    return () => {
      window.removeEventListener('drop', onDrop, true)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDropFallback)
    }
  }, [])

  // First data in a never-saved project: ask where to keep it, once, after the import settles.
  useEffect(
    () =>
      useWorkspace.subscribe((s, prev) => {
        if (prev.doc.sampleOrder.length > 0 || s.doc.sampleOrder.length === 0) return
        if (s.history.past.length === 0) return // opened or restored, not imported
        const f = useProjectFile.getState()
        if (f.prompted || hasLocation(f.file)) return
        useProjectFile.setState({ prompted: true })
        void afterImport().then(promptFirstSave)
      }),
    [],
  )

  useEffect(() => {
    // Window-level desktop hooks (close button, files handed over by a second launch, the launch
    // file) belong to the tab host when the app runs in tabs.
    if (!inTauri() || inTabFrame()) return
    let live = true
    const offs: (() => void)[] = []
    const keep = (off: () => void) => (live ? offs.push(off) : off())
    void (async () => {
      const { invoke } = await import('@tauri-apps/api/core')
      const { listen } = await import('@tauri-apps/api/event')
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      if (!live) return
      // A second launch (double-click while running) forwards its file here.
      keep(await listen<string>('open-file', (e) => void openPath(e.payload)))
      keep(
        await getCurrentWindow().onCloseRequested(async (e) => {
          if (!(await confirmReplace())) e.preventDefault()
        }),
      )
      await autosaveRestored
      if (!live) return
      const path = await invoke<string | null>('initial_file')
      if (path) await openPath(path)
    })().catch(() => undefined)
    return () => {
      live = false
      for (const off of offs) off()
    }
  }, [])
}
