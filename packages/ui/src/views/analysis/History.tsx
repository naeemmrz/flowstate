import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { removeStep, runAnalysis } from '../../runtime/steps'
import { runSelectedAtom, runTimingsAtom } from './atoms'
import { formatDuration, kindMeta, specFromStep, stepKind } from './lib'
import type { Run } from './useRuns'

const STATUS_LABEL: Record<string, string> = {
  pending: 'Waiting',
  running: 'Running',
  ready: 'Done',
  error: 'Failed',
}

export function History({ runs }: { runs: Run[] }) {
  const doc = useWorkspace((s) => s.doc)
  const [selected, setSelected] = useAtom(runSelectedAtom)
  const timings = useAtomValue(runTimingsAtom)
  const setTimings = useSetAtom(runTimingsAtom)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const rerun = async (run: Run) => {
    setError(null)
    setBusy(run.step.id)
    const spec = specFromStep(run.step)
    const started = Date.now()
    try {
      removeStep(run.step.id)
      const id = await runAnalysis(spec)
      setTimings((t) => ({ ...t, [id]: Date.now() - started }))
      setSelected(id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-label="Run history" className="fs-an-section">
      <header className="fs-an-sechead">
        <h2>Runs</h2>
        <span className="fs-an-muted">{runs.length}</span>
      </header>
      {runs.length === 0 ? (
        <p className="fs-hint">
          No analyses yet. Pick one above; results appear here and as new parameters everywhere.
        </p>
      ) : (
        <table className="fs-an-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Method</th>
              <th scope="col">Status</th>
              <th scope="col">Samples</th>
              <th scope="col" className="fs-num">
                Events
              </th>
              <th scope="col" className="fs-num">
                Time
              </th>
              <th scope="col">
                <span className="fs-sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => {
              const kind = stepKind(r.step)
              const names = r.step.sampleIds.map((id) => doc.samples[id]?.name ?? '?')
              return (
                <tr key={r.step.id} className="fs-an-run" aria-selected={selected === r.step.id}>
                  <td>
                    <button
                      type="button"
                      className="fs-an-link"
                      disabled={r.status !== 'ready'}
                      onClick={() => setSelected(r.step.id)}
                    >
                      {r.step.name}
                    </button>
                  </td>
                  <td>{kind ? kindMeta(kind).title : '?'}</td>
                  <td>
                    <span
                      className={`fs-an-chip fs-an-chip-${r.status}`}
                      title={r.error ?? undefined}
                    >
                      {STATUS_LABEL[r.status] ?? r.status}
                    </span>
                  </td>
                  <td title={names.join(', ')}>
                    {names.length === 1 ? names[0] : `${names.length} samples`}
                  </td>
                  <td className="fs-num">{r.result ? r.result.n_used.toLocaleString() : '-'}</td>
                  <td className="fs-num">{formatDuration(timings[r.step.id])}</td>
                  <td className="fs-an-actions">
                    <button
                      type="button"
                      className="fs-an-iconbtn"
                      aria-label={`Re-run ${r.step.name}`}
                      title="Re-run with the same settings"
                      disabled={busy !== null || r.status === 'running'}
                      onClick={() => void rerun(r)}
                    >
                      <RotateCcw size={14} />
                    </button>
                    <button
                      type="button"
                      className="fs-an-iconbtn"
                      aria-label={`Delete ${r.step.name}`}
                      title="Delete run and its parameters"
                      disabled={busy !== null || r.status === 'running'}
                      onClick={() => {
                        if (selected === r.step.id) setSelected(null)
                        removeStep(r.step.id)
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {runs.some((r) => r.status === 'error') && (
        <p className="fs-an-error" role="alert">
          {runs.find((r) => r.status === 'error')?.error ?? 'A run failed.'}
        </p>
      )}
      {error && (
        <p className="fs-an-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
