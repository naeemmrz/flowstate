import * as Tooltip from '@radix-ui/react-tooltip'
import { useAtom } from 'jotai'
import {
  Activity,
  BarChart3,
  FlaskConical,
  FolderTree,
  Info,
  LayoutTemplate,
  Settings,
  Sigma,
  Table2,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { type View, viewAtom } from './atoms'
import { Logo } from './Logo'

const items: { view: View; label: string; key: string; Icon: ComponentType<{ size?: number }> }[] =
  [
    { view: 'workspace', label: 'Workspace', key: '1', Icon: FolderTree },
    { view: 'gating', label: 'Gating', key: '2', Icon: Activity },
    { view: 'compensation', label: 'Compensation & transforms', key: '3', Icon: Sigma },
    { view: 'tables', label: 'Table editor', key: '4', Icon: Table2 },
    { view: 'layout', label: 'Layout editor', key: '5', Icon: LayoutTemplate },
    { view: 'analysis', label: 'Advanced analysis', key: '6', Icon: FlaskConical },
    { view: 'qc', label: 'QC & CyTOF', key: '7', Icon: BarChart3 },
  ]

export function Rail() {
  const [view, setView] = useAtom(viewAtom)
  return (
    <Tooltip.Provider delayDuration={300}>
      <nav className="fs-rail" aria-label="Primary">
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
          {items.map(({ view: v, label, key, Icon }) => (
            <li key={v}>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    className="fs-rail-btn"
                    aria-label={label}
                    aria-current={view === v ? 'page' : undefined}
                    onClick={() => setView(v)}
                  >
                    <Icon size={20} />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content side="right" className="fs-tooltip" sideOffset={6}>
                    {label} <kbd className="fs-kbd">{key}</kbd>
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </li>
          ))}
        </ul>
        <div className="fs-rail-bottom">
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                className="fs-rail-btn"
                aria-label="Settings"
                aria-current={view === 'settings' ? 'page' : undefined}
                onClick={() => setView('settings')}
              >
                <Settings size={20} />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content side="right" className="fs-tooltip" sideOffset={6}>
                Settings
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                className="fs-rail-btn"
                aria-label="About"
                aria-current={view === 'about' ? 'page' : undefined}
                onClick={() => setView('about')}
              >
                <Info size={20} />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content side="right" className="fs-tooltip" sideOffset={6}>
                About
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        </div>
      </nav>
    </Tooltip.Provider>
  )
}
