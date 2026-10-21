import type { AnalysisKind } from '@flowstate/engine'
import { useAtom, useSetAtom } from 'jotai'
import { Boxes, ChartScatter, CircleDot, Grid3x3, Network, Orbit } from 'lucide-react'
import type { ComponentType } from 'react'
import '../../project/ui.css'
import { viewAtom } from '../../shell/atoms'
import { launcherKindAtom } from './atoms'
import { KINDS } from './lib'
import { RunForm } from './RunForm'

const ICONS: Record<AnalysisKind, ComponentType<{ size?: number; 'aria-hidden'?: boolean }>> = {
  pca: ChartScatter,
  tsne: Orbit,
  umap: Network,
  kmeans: CircleDot,
  flowsom: Grid3x3,
  phenograph: Boxes,
}

/** Card grid of analyses; choosing one opens its form inline below the grid. */
export function Launcher({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useAtom(launcherKindAtom)
  const setView = useSetAtom(viewAtom)
  return (
    <section aria-label="Run an analysis" className="fs-an-section">
      <header className="fs-an-sechead">
        <h2>New analysis</h2>
      </header>
      <ul className="fs-an-cards">
        {KINDS.map((k) => {
          const Icon = ICONS[k.id]
          return (
            <li key={k.id}>
              <button
                type="button"
                className="fs-an-card"
                aria-pressed={open === k.id}
                disabled={disabled}
                onClick={() => setOpen(open === k.id ? null : k.id)}
              >
                <Icon size={18} aria-hidden />
                <strong>{k.title}</strong>
                <span>{k.blurb}</span>
              </button>
            </li>
          )
        })}
      </ul>
      {disabled && (
        <div className="fs-an-empty">
          <p className="fs-hint">Import samples in the Workspace to run an analysis.</p>
          <button
            type="button"
            className="fsx-btn fsx-btn-primary"
            onClick={() => setView('workspace')}
          >
            Go to Workspace
          </button>
        </div>
      )}
      {open && !disabled && <RunForm key={open} kind={open} />}
    </section>
  )
}
