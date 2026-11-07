import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import {
  Activity,
  BarChart3,
  ChevronsLeft,
  ChevronsRight,
  FlaskConical,
  FolderTree,
  HelpCircle,
  Info,
  LayoutTemplate,
  Settings,
  Sigma,
  Table2,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { narrowAtom, railExpandedAtom, type View, viewAtom } from './atoms'
import { Logo } from './Logo'
import { shortcutsOpenAtom } from './ShortcutsDialog'

const items: {
  view: View
  label: string
  short: string
  key: string
  Icon: ComponentType<{ size?: number }>
}[] = [
  { view: 'workspace', label: 'Workspace', short: 'Workspace', key: '1', Icon: FolderTree },
  { view: 'gating', label: 'Gating', short: 'Gating', key: '2', Icon: Activity },
  {
    view: 'compensation',
    label: 'Compensation & transforms',
    short: 'Compensate',
    key: '3',
    Icon: Sigma,
  },
  { view: 'tables', label: 'Table editor', short: 'Tables', key: '4', Icon: Table2 },
  { view: 'layout', label: 'Layout editor', short: 'Layout', key: '5', Icon: LayoutTemplate },
  { view: 'analysis', label: 'Advanced analysis', short: 'Analysis', key: '6', Icon: FlaskConical },
  { view: 'qc', label: 'QC & CyTOF', short: 'QC', key: '7', Icon: BarChart3 },
]

/** The rail shows labels unless collapsed to icons by the user or squeezed by a narrow window. */
export function useRailLabels(): boolean {
  const expanded = useAtomValue(railExpandedAtom)
  const narrow = useAtomValue(narrowAtom)
  return expanded && !narrow
}

export function Rail() {
  const [view, setView] = useAtom(viewAtom)
  const [expanded, setExpanded] = useAtom(railExpandedAtom)
  const labels = useRailLabels()
  const setShortcuts = useSetAtom(shortcutsOpenAtom)
  return (
    <nav
      id="fs-nav"
      tabIndex={-1}
      className="fs-rail"
      aria-label="Primary"
      data-labels={labels || undefined}
    >
      <button
        type="button"
        className="fs-brand"
        data-tip="About FlowState"
        aria-label="About FlowState"
        onClick={() => setView('about')}
      >
        <Logo size={34} />
      </button>
      <ul>
        {items.map(({ view: v, label, short, key, Icon }) => (
          <li key={v}>
            <button
              type="button"
              className="fs-rail-btn"
              aria-label={short}
              data-tip={label}
              data-tip-key={key}
              data-tip-side="right"
              aria-current={view === v ? 'page' : undefined}
              onClick={() => setView(v)}
            >
              <Icon size={20} />
              {labels && (
                <span className="fs-rail-label" aria-hidden="true">
                  {short}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <div className="fs-rail-bottom">
        <button
          type="button"
          className="fs-rail-btn"
          aria-label="Help"
          data-testid="rail-help"
          data-tip="Help: keyboard shortcuts and user guide"
          data-tip-key="?"
          data-tip-side="right"
          onClick={() => setShortcuts(true)}
        >
          <HelpCircle size={20} />
          {labels && (
            <span className="fs-rail-label" aria-hidden="true">
              Help
            </span>
          )}
        </button>
        <button
          type="button"
          className="fs-rail-btn"
          aria-label="Settings"
          data-tip="Settings"
          data-tip-side="right"
          aria-current={view === 'settings' ? 'page' : undefined}
          onClick={() => setView('settings')}
        >
          <Settings size={20} />
          {labels && (
            <span className="fs-rail-label" aria-hidden="true">
              Settings
            </span>
          )}
        </button>
        <button
          type="button"
          className="fs-rail-btn"
          aria-label="About"
          data-tip="About"
          data-tip-side="right"
          aria-current={view === 'about' ? 'page' : undefined}
          onClick={() => setView('about')}
        >
          <Info size={20} />
          {labels && (
            <span className="fs-rail-label" aria-hidden="true">
              About
            </span>
          )}
        </button>
        <button
          type="button"
          className="fs-rail-btn fs-rail-collapse"
          data-testid="rail-toggle"
          aria-label={expanded ? 'Collapse the navigation to icons' : 'Show navigation labels'}
          data-tip={expanded ? 'Collapse to icons' : 'Show labels'}
          data-tip-side="right"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronsLeft size={18} /> : <ChevronsRight size={18} />}
          {labels && (
            <span className="fs-rail-label" aria-hidden="true">
              Icons
            </span>
          )}
        </button>
      </div>
    </nav>
  )
}
