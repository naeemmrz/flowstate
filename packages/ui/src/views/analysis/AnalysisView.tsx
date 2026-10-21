import { useWorkspace } from '@flowstate/state'
import { useAtom } from 'jotai'
import { useEffect } from 'react'
import { runSelectedAtom } from './atoms'
import { Explorer } from './Explorer'
import { History } from './History'
import { Launcher } from './Launcher'
import { useRuns } from './useRuns'
import './analysis.css'

export function AnalysisView() {
  const nSamples = useWorkspace((s) => s.doc.sampleOrder.length)
  const runs = useRuns()
  const [selected, setSelected] = useAtom(runSelectedAtom)
  const running = runs.some((r) => r.status === 'running')

  // Keep the explorer on a valid run: the newest finished one by default.
  useEffect(() => {
    if (selected && runs.some((r) => r.step.id === selected)) return
    const first = runs.find((r) => r.status === 'ready')
    setSelected(first?.step.id ?? null)
  }, [runs, selected, setSelected])

  const run = runs.find((r) => r.step.id === selected)

  return (
    <div className="fs-an" data-testid="analysis-view">
      <Launcher disabled={nSamples === 0} />
      <History runs={runs} />
      {run ? (
        <Explorer run={run} allRuns={runs} />
      ) : runs.length === 0 ? null : (
        <section className="fs-an-section" aria-label="Results">
          <p className="fs-hint">
            {running
              ? 'Running… results appear here when the analysis finishes.'
              : 'Results appear here: an embedding you can lasso into gates, a cluster heatmap, and per-sample frequencies.'}
          </p>
        </section>
      )}
    </div>
  )
}
