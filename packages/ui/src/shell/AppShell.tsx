import { useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { type CSSProperties, useEffect } from 'react'
import { commands } from '../commands/registry'
import { applyTheme, THEMES } from '../design-system/themes'
import { ProjectDialogs } from '../project/ProjectDialogs'
import { useProjectFiles } from '../project/useProjectFiles'
import { useRuntimeSync, useStepSync } from '../runtime'
import {
  inspectorOpenAtom,
  inspectorWidthAtom,
  paletteOpenAtom,
  themeAtom,
  toastAtom,
  type View,
  viewAtom,
} from './atoms'
import { CommandPalette } from './CommandPalette'
import { useEngine } from './EngineProvider'
import { Inspector } from './Inspector'
import { PanelResizer } from './PanelResizer'
import { Rail } from './Rail'
import { Stage } from './Stage'
import { StatusBar } from './StatusBar'
import { applyUiSettings, useSettings } from './settings'
import { TooltipLayer } from './TooltipLayer'
import { useAutosave } from './useAutosave'
import { useShortcuts } from './useShortcuts'

const views: [View, string, string][] = [
  ['workspace', 'Go to Workspace', '1'],
  ['gating', 'Go to Gating', '2'],
  ['compensation', 'Go to Compensation & transforms', '3'],
  ['tables', 'Go to Table editor', '4'],
  ['layout', 'Go to Layout editor', '5'],
  ['analysis', 'Go to Advanced analysis', '6'],
  ['qc', 'Go to QC & CyTOF', '7'],
]

export function AppShell() {
  const engine = useEngine()
  const setView = useSetAtom(viewAtom)
  const setPalette = useSetAtom(paletteOpenAtom)
  const [inspectorOpen, setInspector] = useAtom(inspectorOpenAtom)
  const [inspectorW, setInspectorW] = useAtom(inspectorWidthAtom)
  const [theme, setTheme] = useAtom(themeAtom)
  const setToast = useSetAtom(toastAtom)
  const ws = useWorkspace()
  useShortcuts()
  useAutosave()
  useProjectFiles()
  useRuntimeSync()
  useStepSync()

  // The browser's own menu (Save, Print, More tools…) has no place in the app; text fields keep theirs.
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const t = e.target
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName)))
        return
      e.preventDefault()
    }
    document.addEventListener('contextmenu', onMenu)
    return () => document.removeEventListener('contextmenu', onMenu)
  }, [])

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  const density = useSettings((s) => s.density)
  const fontSize = useSettings((s) => s.fontSize)
  useEffect(() => {
    applyUiSettings({ ...useSettings.getState(), density, fontSize })
  }, [density, fontSize])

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
        id: 'view.about',
        title: 'About FlowState',
        group: 'Navigate',
        run: () => setView('about'),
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
        title: 'Cycle theme',
        group: 'View',
        run: () =>
          setTheme((t) => {
            const ids = [...THEMES.map((x) => x.id), 'system' as const]
            return ids[(ids.indexOf(t) + 1) % ids.length] ?? 'flowstate-dark'
          }),
      },
      ...THEMES.map((t) => ({
        id: `view.theme.${t.id}`,
        title: `Theme: ${t.label}`,
        group: 'View' as const,
        run: () => setTheme(t.id),
      })),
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
        id: 'edit.redo.y',
        title: 'Redo',
        group: 'Workspace',
        shortcut: 'mod+y',
        run: () => ws.redo(),
        when: () => ws.canRedo(),
      },
      // At either end of the history say so instead of doing nothing.
      {
        id: 'edit.undo.none',
        title: 'Nothing to undo',
        group: 'Workspace',
        shortcut: 'mod+z',
        run: () => toast('Nothing to undo'),
        when: () => !ws.canUndo(),
      },
      ...['mod+shift+z', 'mod+y'].map((shortcut, i) => ({
        id: `edit.redo.none${i}`,
        title: 'Nothing to redo',
        group: 'Workspace' as const,
        shortcut,
        run: () => toast('Nothing to redo'),
        when: () => !ws.canRedo(),
      })),
      {
        id: 'debug.hello',
        title: 'Say hello from the Rust engine',
        group: 'Debug',
        run: async () => toast(engine ? await engine.hello('FlowState') : 'Engine not ready yet'),
      },
    ])
  }, [engine, setPalette, setView, setInspector, setTheme, setToast, ws])

  return (
    <div className="fs-shell" style={{ '--fs-inspector-w': `${inspectorW}px` } as CSSProperties}>
      <TooltipLayer />
      <Rail />
      <Stage />
      <Inspector />
      {inspectorOpen && (
        <PanelResizer
          side="right"
          width={inspectorW}
          onChange={setInspectorW}
          label="Resize right panel"
          style={{ right: inspectorW - 3 }}
        />
      )}
      <StatusBar />
      <CommandPalette />
      <ProjectDialogs />
    </div>
  )
}
