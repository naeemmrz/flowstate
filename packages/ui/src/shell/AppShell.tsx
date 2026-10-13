import { useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { useEffect } from 'react'
import { commands } from '../commands/registry'
import { useRuntimeSync, useStepSync } from '../runtime'
import {
  inspectorOpenAtom,
  paletteOpenAtom,
  themeAtom,
  toastAtom,
  type View,
  viewAtom,
} from './atoms'
import { CommandPalette } from './CommandPalette'
import { useEngine } from './EngineProvider'
import { Inspector } from './Inspector'
import { Rail } from './Rail'
import { Stage } from './Stage'
import { StatusBar } from './StatusBar'
import { useAutosave } from './useAutosave'
import { useShortcuts } from './useShortcuts'

const views: [View, string, string][] = [
  ['workspace', 'Go to Workspace', '1'],
  ['gating', 'Go to Gating', '2'],
  ['layout', 'Go to Layout editor', '3'],
  ['tables', 'Go to Table editor', '4'],
  ['compensation', 'Go to Compensation & transforms', '5'],
  ['analysis', 'Go to Advanced analysis', '6'],
  ['qc', 'Go to QC dashboard', '7'],
]

export function AppShell() {
  const engine = useEngine()
  const setView = useSetAtom(viewAtom)
  const setPalette = useSetAtom(paletteOpenAtom)
  const setInspector = useSetAtom(inspectorOpenAtom)
  const [theme, setTheme] = useAtom(themeAtom)
  const setToast = useSetAtom(toastAtom)
  const ws = useWorkspace()
  useShortcuts()
  useAutosave()
  useRuntimeSync()
  useStepSync()

  useEffect(() => {
    const root = document.documentElement
    if (theme === 'system') root.removeAttribute('data-theme')
    else root.setAttribute('data-theme', theme)
  }, [theme])

  useEffect(() => {
    const toast = (text: string) => setToast({ id: Date.now(), text })
    return commands.registerAll([
      {
        id: 'palette.open',
        title: 'Open command palette',
        group: 'Navigate',
        shortcut: 'mod+k',
        run: () => setPalette((o) => !o),
      },
      ...views.map(([v, title, key]) => ({
        id: `view.${v}`,
        title,
        group: 'Navigate' as const,
        shortcut: key,
        run: () => setView(v),
      })),
      {
        id: 'view.settings',
        title: 'Open settings',
        group: 'Navigate',
        shortcut: 'mod+,',
        run: () => setView('settings'),
      },
      {
        id: 'view.inspector',
        title: 'Toggle inspector',
        group: 'View',
        shortcut: 'mod+i',
        run: () => setInspector((o) => !o),
      },
      {
        id: 'view.theme',
        title: 'Cycle theme (system → light → dark)',
        group: 'View',
        run: () => setTheme((t) => (t === 'system' ? 'light' : t === 'light' ? 'dark' : 'system')),
      },
      {
        id: 'edit.undo',
        title: 'Undo',
        group: 'Workspace',
        shortcut: 'mod+z',
        run: () => ws.undo(),
        when: () => ws.canUndo(),
      },
      {
        id: 'edit.redo',
        title: 'Redo',
        group: 'Workspace',
        shortcut: 'mod+shift+z',
        run: () => ws.redo(),
        when: () => ws.canRedo(),
      },
      {
        id: 'debug.hello',
        title: 'Say hello from the Rust engine',
        group: 'Debug',
        run: async () => toast(engine ? await engine.hello('FlowState') : 'Engine not ready yet'),
      },
    ])
  }, [engine, setPalette, setView, setInspector, setTheme, setToast, ws])

  return (
    <div className="fs-shell">
      <Rail />
      <Stage />
      <Inspector />
      <StatusBar />
      <CommandPalette />
    </div>
  )
}
