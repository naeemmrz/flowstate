import { useWorkspace } from '@flowstate/state'
import { getDefaultStore, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { type CSSProperties, useEffect } from 'react'
import { useClaudeLink } from '../claude/useClaudeLink'
import { commands } from '../commands/registry'
import { askConfirm, ConfirmHost } from '../design-system/confirm'
import { applyTheme, THEMES } from '../design-system/themes'
import { ProjectDialogs } from '../project/ProjectDialogs'
import { useProjectFiles } from '../project/useProjectFiles'
import { useRuntimeSync, useStepSync } from '../runtime'
import { inTabFrame, postToHost } from '../tabs/frame'
import { usePrefsSync, useTabFrame } from '../tabs/useTabFrame'
import { DuplicatePrompt, MemoryPrompt } from '../views/workspace/MemoryPrompt'
import {
  guideDismissedAtom,
  guideReopenedAtom,
  inspectorOpenAtom,
  inspectorWidthAtom,
  narrowAtom,
  overlayAtom,
  paletteOpenAtom,
  themeAtom,
  toastAtom,
  type View,
  viewAtom,
} from './atoms'
import { CommandPalette } from './CommandPalette'
import { FocusKeeper } from './FocusKeeper'
import { openUserGuide } from './help'
import { Inspector } from './Inspector'
import { Rail, useRailLabels } from './Rail'
import { openHelpAtom, ShortcutsDialog } from './ShortcutsDialog'
import { Stage } from './Stage'
import { StatusBar } from './StatusBar'
import { applyUiSettings, useSettings } from './settings'
import { Toaster } from './Toaster'
import { TooltipLayer } from './TooltipLayer'
import { redoWithFeedback, undoWithFeedback } from './undo'
import { useAutosave } from './useAutosave'
import { useShortcuts } from './useShortcuts'
import { remoteCommandDefs } from './viewCommands'

const views: [View, string, string][] = [
  ['workspace', 'Go to Workspace', '1'],
  ['gating', 'Go to Gating', '2'],
  ['compensation', 'Go to Compensate (compensation and transforms)', '3'],
  ['tables', 'Go to Table editor', '4'],
  ['layout', 'Go to Layout editor', '5'],
  ['analysis', 'Go to Advanced analysis', '6'],
  ['qc', 'Go to QC & CyTOF', '7'],
]

/** Words people type for a screen that are not in its name. */
const VIEW_WORDS: Partial<Record<View, string>> = {
  workspace: 'samples files import groups keywords',
  gating: 'gates plots populations',
  compensation: 'spillover matrix unmixing scales logicle biexponential arcsinh',
  tables: 'statistics stats counts percentages export csv excel prism charts',
  layout: 'figures pages pdf svg png export',
  analysis: 'umap tsne t-sne pca flowsom phenograph kmeans clustering dimensionality reduction',
  qc: 'quality control flow rate drift doublets margin beads normalisation debarcoding',
}

/** The view's left column (see `.fs-left-open` in shell.css). */
const LEFT_PANEL =
  '.fs-left-open > :is(.fsq, .fsx-comp, .fsx-tbl, .fs-lay, .fsx-ws, .fs-g-root) > :first-child'

/** Skip links: focus the target region. */
const skipTo = (id: string) => document.getElementById(id)?.focus()

export function AppShell() {
  const setView = useSetAtom(viewAtom)
  const setPalette = useSetAtom(paletteOpenAtom)
  const setInspector = useSetAtom(inspectorOpenAtom)
  const inspectorW = useAtomValue(inspectorWidthAtom)
  const openHelp = useSetAtom(openHelpAtom)
  const [theme, setTheme] = useAtom(themeAtom)
  const setToast = useSetAtom(toastAtom)
  const narrow = useAtomValue(narrowAtom)
  const [overlay, setOverlay] = useAtom(overlayAtom)
  const view = useAtomValue(viewAtom)
  const railLabels = useRailLabels()
  const setGuideDismissed = useSetAtom(guideDismissedAtom)
  const setGuideReopened = useSetAtom(guideReopenedAtom)
  useShortcuts()
  useAutosave()
  useProjectFiles()
  useTabFrame()
  usePrefsSync()
  useRuntimeSync()
  useStepSync()
  useClaudeLink()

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

  // Overlay panels close on a view change, on a wide window, on Escape and on a press outside them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: view and narrow are the triggers
  useEffect(() => setOverlay(null), [view, narrow, setOverlay])
  useEffect(() => {
    if (!overlay) return
    // the left overlay is the view's own first column
    const left = () => document.querySelector(LEFT_PANEL)
    const inside = (t: EventTarget | null) =>
      t instanceof Element &&
      (!t.closest('.fs-shell') ||
        !!t.closest('.fs-overlay-panel, [data-overlay-toggle]') ||
        !!left()?.contains(t))
    const down = (e: PointerEvent) => {
      if (!inside(e.target)) setOverlay(null)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOverlay(null)
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key)
    }
  }, [overlay, setOverlay])

  const density = useSettings((s) => s.density)
  const fontSize = useSettings((s) => s.fontSize)
  useEffect(() => {
    applyUiSettings({ ...useSettings.getState(), density, fontSize })
  }, [density, fontSize])

  useEffect(() => {
    const toast = (text: string) => setToast({ id: Date.now(), text })
    // "Undid: …" offers Redo and "Redid: …" offers Undo, so a press too many is one click back.
    const undo = async () => {
      const t = await undoWithFeedback((m) =>
        askConfirm({
          title: 'Undo the import?',
          message: m,
          confirmLabel: 'Undo import',
          danger: true,
        }),
      )
      if (t)
        setToast({
          id: Date.now(),
          text: t,
          ...(t.startsWith('Undid') ? { action: { label: 'Redo', run: redo } } : {}),
        })
    }
    const redo = () => {
      const t = redoWithFeedback()
      setToast({
        id: Date.now(),
        text: t,
        ...(t.startsWith('Redid') ? { action: { label: 'Undo', run: () => void undo() } } : {}),
      })
    }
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
        keywords: VIEW_WORDS[v],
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
        run: () =>
          getDefaultStore().get(narrowAtom)
            ? setOverlay((o) => (o === 'inspector' ? null : 'inspector'))
            : setInspector((o) => !o),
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
        keywords: `${t.id.replace(/[^a-z]+/g, ' ')} appearance colours mode`,
        group: 'View' as const,
        run: () => setTheme(t.id),
      })),
      {
        id: 'view.theme.system',
        title: 'Theme: Match system',
        keywords: 'dark light appearance colours mode auto',
        group: 'View',
        run: () => setTheme('system'),
      },
      {
        id: 'gating.layout.grid',
        title: 'Gating: show a 2×2 grid of plots',
        group: 'Gating',
        run: () => useSettings.getState().set({ gatingLayout: 'grid' }),
      },
      {
        id: 'gating.layout.single',
        title: 'Gating: show one large plot',
        group: 'Gating',
        run: () => useSettings.getState().set({ gatingLayout: 'single' }),
      },
      {
        id: 'help.open',
        title: 'Help: concepts, shortcuts and user guide',
        group: 'Help',
        shortcut: 'f1',
        run: () => openHelp('guide'),
      },
      {
        id: 'help.guide',
        title: 'Help: open the user guide',
        group: 'Help',
        run: openUserGuide,
      },
      {
        id: 'help.gettingStarted',
        title: 'Help: show the getting started card',
        group: 'Help',
        run: () => {
          setGuideDismissed(false)
          setGuideReopened(true)
          setView('workspace')
        },
      },
      {
        id: 'help.shortcuts',
        title: 'Keyboard shortcuts',
        group: 'Help',
        shortcut: '?',
        run: () => openHelp('keys'),
      },
      // Undo/redo stay listed (greyed out at either end); the keys then say why nothing happened.
      {
        id: 'edit.undo',
        title: 'Undo',
        group: 'Workspace',
        shortcut: 'mod+z',
        enabled: () => useWorkspace.getState().canUndo(),
        run: () => void undo(),
      },
      {
        id: 'edit.redo',
        title: 'Redo',
        group: 'Workspace',
        shortcut: 'mod+shift+z',
        enabled: () => useWorkspace.getState().canRedo(),
        run: redo,
      },
      {
        id: 'edit.redo.y',
        title: 'Redo',
        group: 'Workspace',
        shortcut: 'mod+y',
        hidden: true,
        run: redo,
      },
      ...remoteCommandDefs(setView, toast),
    ])
  }, [
    setPalette,
    setView,
    setInspector,
    setTheme,
    setToast,
    openHelp,
    setOverlay,
    setGuideDismissed,
    setGuideReopened,
  ])

  return (
    <div
      className={narrow ? 'fs-shell fs-narrow' : 'fs-shell'}
      data-overlay={overlay ?? undefined}
      style={
        {
          '--fs-inspector-w': `${inspectorW}px`,
          '--fs-rail-w': railLabels ? '76px' : '52px',
        } as CSSProperties
      }
    >
      {inTabFrame() && (
        // with FlowState's tabs the app is a frame under the tab bar: Tab reaches the bar from here
        <button
          type="button"
          className="fs-skip"
          data-testid="skip-tabbar"
          onClick={() => postToHost({ fs: 'tabs', type: 'command', command: 'focus-bar' })}
        >
          Skip to the tab bar
        </button>
      )}
      <button type="button" className="fs-skip" onClick={() => skipTo('fs-nav')}>
        Skip to navigation
      </button>
      <button type="button" className="fs-skip" onClick={() => skipTo('fs-main')}>
        Skip to main content
      </button>
      <TooltipLayer />
      <FocusKeeper />
      <Rail />
      <Stage />
      <Inspector />
      <StatusBar />
      <CommandPalette />
      <ShortcutsDialog />
      <ProjectDialogs />
      {/* import questions, whichever view an import starts from */}
      <MemoryPrompt />
      <DuplicatePrompt />
      <Toaster />
      <ConfirmHost />
    </div>
  )
}
