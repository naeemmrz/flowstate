import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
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
import { Inspector } from './Inspector'
import { Rail } from './Rail'
import { ShortcutsDialog, shortcutsOpenAtom } from './ShortcutsDialog'
import { Stage } from './Stage'
import { StatusBar } from './StatusBar'
import { applyUiSettings, useSettings } from './settings'
import { TooltipLayer } from './TooltipLayer'
import { redoWithFeedback, undoWithFeedback } from './undo'
import { useAutosave } from './useAutosave'
import { useShortcuts } from './useShortcuts'
import { remoteCommandDefs } from './viewCommands'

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
  const setView = useSetAtom(viewAtom)
  const setPalette = useSetAtom(paletteOpenAtom)
  const setInspector = useSetAtom(inspectorOpenAtom)
  const inspectorW = useAtomValue(inspectorWidthAtom)
  const setShortcuts = useSetAtom(shortcutsOpenAtom)
  const [theme, setTheme] = useAtom(themeAtom)
  const setToast = useSetAtom(toastAtom)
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
        id: 'view.theme.system',
        title: 'Theme: Match system',
        group: 'View',
        run: () => setTheme('system'),
      },
      {
        id: 'help.shortcuts',
        title: 'Keyboard shortcuts',
        group: 'Help',
        shortcut: '?',
        run: () => setShortcuts(true),
      },
      // Undo/redo stay listed (greyed out at either end); the keys then say why nothing happened.
      {
        id: 'edit.undo',
        title: 'Undo',
        group: 'Workspace',
        shortcut: 'mod+z',
        enabled: () => useWorkspace.getState().canUndo(),
        run: () => {
          const t = undoWithFeedback((m) => window.confirm(m))
          if (t) toast(t)
        },
      },
      {
        id: 'edit.redo',
        title: 'Redo',
        group: 'Workspace',
        shortcut: 'mod+shift+z',
        enabled: () => useWorkspace.getState().canRedo(),
        run: () => toast(redoWithFeedback()),
      },
      {
        id: 'edit.redo.y',
        title: 'Redo',
        group: 'Workspace',
        shortcut: 'mod+y',
        hidden: true,
        run: () => toast(redoWithFeedback()),
      },
      ...remoteCommandDefs(setView, toast),
    ])
  }, [setPalette, setView, setInspector, setTheme, setToast, setShortcuts])

  return (
    <div className="fs-shell" style={{ '--fs-inspector-w': `${inspectorW}px` } as CSSProperties}>
      <TooltipLayer />
      <Rail />
      <Stage />
      <Inspector />
      <StatusBar />
      <CommandPalette />
      <ShortcutsDialog />
      <ProjectDialogs />
    </div>
  )
}
