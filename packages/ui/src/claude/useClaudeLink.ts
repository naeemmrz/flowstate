import { useWorkspace } from '@flowstate/state'
import { useEffect, useRef, useState } from 'react'
import { projectName, useProjectFile } from '../project/fileState'
import { useSettings } from '../shell/settings'
import { autosaveRestored } from '../shell/useAutosave'
import { tabId } from '../tabs/frame'
import { nonce } from './hmac'
import { Link, useLinkStatus } from './link'
import { desktopSetup, isWholeCode, onCodeStorage, useTypedCode } from './setup'

/** What Claude is told about this window before it asks (`list_projects`). */
function windowState() {
  const { doc } = useWorkspace.getState()
  const file = useProjectFile.getState().file
  return {
    name: projectName(file, doc),
    file: file?.path ?? file?.name ?? null,
    samples: doc.sampleOrder.length,
    access: useSettings.getState().claude === 'edit' ? 'read and edit' : 'read only',
  }
}

/** Keep this window reachable for Claude Code while the user allows it. */
export function useClaudeLink(): void {
  const access = useSettings((s) => s.claude)
  const on = access !== 'off'
  const typed = useTypedCode((s) => s.code)
  const [own, setOwn] = useState<string | null>(null)
  const link = useRef<Link | null>(null)
  const code = own ?? typed

  useEffect(() => {
    window.addEventListener('storage', onCodeStorage)
    return () => window.removeEventListener('storage', onCodeStorage)
  }, [])

  useEffect(() => {
    if (!on) return
    let live = true
    desktopSetup().then(
      (s) => live && setOwn(s?.code ?? null),
      (e) => live && useLinkStatus.setState({ problem: String(e) }),
    )
    return () => {
      live = false
    }
  }, [on])

  useEffect(() => {
    if (!on || !isWholeCode(code)) return
    let live = true
    let made: Link | undefined
    // the last session comes back first, so the first answer is about the user's project
    void autosaveRestored.then(() => {
      if (!live) return
      made = new Link({
        code,
        id: tabId() ?? `w${nonce().slice(0, 7)}`,
        state: windowState,
        // the tools draw and export: loaded only once they are wanted
        run: async (...call) => (await import('./tools')).runTool(...call),
      })
      link.current = made
      made.start()
    })
    return () => {
      live = false
      made?.stop()
      link.current = null
    }
  }, [on, code])

  // biome-ignore lint/correctness/useExhaustiveDependencies: these are what the window's state shows
  useEffect(() => {
    link.current?.announce()
  }, [
    access,
    useWorkspace((s) => projectName(null, s.doc)),
    useWorkspace((s) => s.doc.sampleOrder.length),
    useProjectFile((s) => s.file),
  ])
}
