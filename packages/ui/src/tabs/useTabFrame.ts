import { saveAutosave, useWorkspace } from '@flowstate/state'
import { useSetAtom } from 'jotai'
import { useEffect } from 'react'
import { commands, isMac } from '../commands/registry'
import { loadTheme } from '../design-system/themes'
import { confirmReplace, openPath } from '../project/commands'
import { inTauri } from '../project/download'
import { projectName, useDirty, useProjectFile, windowTitle } from '../project/fileState'
import { themeAtom } from '../shell/atoms'
import { applyUiSettings, useSettings } from '../shell/settings'
import { autosaveRestored } from '../shell/useAutosave'
import { inTabFrame, postToHost } from './frame'
import { type HostMessage, isTabsMessage, tabShortcut } from './protocol'

/**
 * Preferences changed in another tab (or browser tab) of FlowState: follow them here too, so the
 * theme and settings are the same everywhere without a reload.
 */
export function usePrefsSync(): void {
  const setTheme = useSetAtom(themeAtom)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'flowstate.theme') setTheme(loadTheme())
      if (e.key === 'flowstate.settings') {
        void Promise.resolve(useSettings.persist.rehydrate()).then(() => applyUiSettings())
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [setTheme])
}

/** This app as one of FlowState's tabs: report to the tab host and take its requests. */
export function useTabFrame(): void {
  const frame = inTabFrame()
  const dirty = useDirty()
  const file = useProjectFile((s) => s.file)
  const doc = useWorkspace((s) => s.doc)
  const name = projectName(file, doc)
  const samples = doc.sampleOrder.length
  const docId = doc.id
  const path = file?.path

  useEffect(() => {
    if (!frame) return
    postToHost({
      fs: 'tabs',
      type: 'state',
      name,
      windowTitle: windowTitle(name, dirty),
      dirty,
      samples,
      docId,
      ...(path ? { path } : {}),
    })
  }, [frame, name, dirty, samples, docId, path])

  useEffect(() => {
    if (!frame) return
    let live = true
    void autosaveRestored.then(() => {
      if (live) postToHost({ fs: 'tabs', type: 'ready' })
    })
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent || e.origin !== window.location.origin) return
      if (!isTabsMessage(e.data)) return
      const m = e.data as HostMessage
      if (m.type === 'open-path') void openPath(m.path)
      if (m.type === 'close') {
        void (async () => {
          let ok = false
          try {
            ok = await confirmReplace()
            if (ok) {
              // the normal leave-the-page save (synchronous copy first), then a full write
              window.dispatchEvent(new Event('pagehide'))
              await saveAutosave(
                useWorkspace.getState().doc,
                useProjectFile.getState().file?.path,
              ).catch(() => undefined)
            }
          } finally {
            postToHost({ fs: 'tabs', type: 'close-answer', ok, nonce: m.nonce })
          }
        })()
      }
    }
    // Tab shortcuts pressed here go to the host, which never sees this page's keys.
    const onKey = (e: KeyboardEvent) => {
      const hit = tabShortcut(e, inTauri(), isMac)
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      postToHost({
        fs: 'tabs',
        type: 'command',
        command: hit.command,
        ...(hit.index !== undefined ? { index: hit.index } : {}),
      })
    }
    window.addEventListener('message', onMessage)
    window.addEventListener('keydown', onKey, true)
    // the same actions in the command palette (Ctrl+K)
    const send = (command: 'new' | 'close' | 'next' | 'prev') => () =>
      postToHost({ fs: 'tabs', type: 'command', command })
    const offCommands = commands.registerAll([
      { id: 'tab.new', title: 'New tab', group: 'View', viewKey: 'alt+t', run: send('new') },
      { id: 'tab.close', title: 'Close tab', group: 'View', viewKey: 'alt+w', run: send('close') },
      { id: 'tab.next', title: 'Next tab', group: 'View', viewKey: 'alt+PgDn', run: send('next') },
      {
        id: 'tab.prev',
        title: 'Previous tab',
        group: 'View',
        viewKey: 'alt+PgUp',
        run: send('prev'),
      },
    ])
    return () => {
      live = false
      offCommands()
      window.removeEventListener('message', onMessage)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [frame])
}
