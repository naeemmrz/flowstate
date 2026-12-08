import { useWorkspace } from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Modal } from '../../design-system/components'
import { loadedEventBytes, useRuntime } from '../../runtime'
import { runMemoryProblem, shapeOfRequest } from '../../runtime/runMemory'
import {
  deleteRun,
  rerunAnalysis,
  runDependents,
  stepDuration,
  useSteps,
} from '../../runtime/steps'
import { toastAtom } from '../../shell/atoms'
import { runSelectedAtom, runTimingsAtom } from './atoms'
import {
  engineMessage,
  formatDuration,
  kindMeta,
  middleEllipsis,
  perSampleCap,
  specFromStep,
  stepKind,
} from './lib'
import { RunError } from './RunError'
import { RunProgress } from './RunProgress'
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
  // a re-run the memory guard refused, with the size that would pass
  const [refused, setRefused] = useState<{ run: Run; suggest: number } | null>(null)
  const results = useSteps((s) => s.results)
  const restarted = useSteps((s) => s.restarted)
  const setToast = useSetAtom(toastAtom)
  const [confirm, setConfirm] = useState<{ run: Run; rerun: boolean } | null>(null)
  useRestartTimes(runs)

  const remove = (run: Run) => {
    if (selected === run.step.id) setSelected(null)
    // a toast about this run's gates would now point at nothing
    setToast(null)
    deleteRun(run.step.id)
  }

  /** Ask first when gates depend on the run (deleting it removes them). */
  const ask = (run: Run, rerunIt: boolean) => {
    const dep = runDependents(doc, run.step.id)
    if (dep.gates.length > 0 || (!rerunIt && dep.columns.length > 0))
      setConfirm({ run, rerun: rerunIt })
    else if (rerunIt) void rerun(run)
    else remove(run)
  }

  const rerun = async (run: Run, fitEvents?: number) => {
    setError(null)
    setRefused(null)
    const spec = specFromStep(run.step)
    // the same memory guard as the form: Retry must not start a run that is known not to fit
    if (useRuntime.getState().engine?.kind === 'wasm') {
      const sizes = spec.inputs.map((i) => doc.samples[i.sampleId]?.nEvents ?? 0)
      const shape = shapeOfRequest(run.step.request, (id) => doc.samples[id]?.nEvents ?? 0)
      if (fitEvents !== undefined)
        spec.maxEventsPerSample = kindMeta(spec.kind).capTotal
          ? perSampleCap(spec.kind, fitEvents, sizes.length, sizes)
          : Math.max(1, Math.floor(fitEvents / Math.max(1, sizes.length)))
      const shape2 =
        shape && fitEvents !== undefined && spec.maxEventsPerSample !== null
          ? shapeOfRequest(
              { ...run.step.request, max_events_per_sample: spec.maxEventsPerSample },
              (id) => doc.samples[id]?.nEvents ?? 0,
            )
          : shape
      const problem = shape2 ? runMemoryProblem(shape2, loadedEventBytes()) : null
      if (problem) {
        setError(`Not re-run: ${problem.message}`)
        if (problem.suggest !== null) setRefused({ run, suggest: problem.suggest })
        return
      }
    }
    setBusy(run.step.id)
    const started = Date.now()
    try {
      const id = await rerunAnalysis(run.step.id, spec, (sid) => {
        if (selected === run.step.id) setSelected(sid)
      })
      setTimings((t) => ({ ...t, [id]: Date.now() - started }))
      setSelected(id)
    } catch (e) {
      const msg = engineMessage(e instanceof Error ? e.message : String(e))
      const back = !!useWorkspace.getState().doc.steps[run.step.id]
      setError(back ? `Re-run of ${run.step.name} stopped: ${msg} The previous run was kept.` : msg)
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
                      title={r.error ? engineMessage(r.error) : undefined}
                    >
                      {STATUS_LABEL[r.status] ?? r.status}
                    </span>
                    {restarted[r.step.id] && (
                      <span className="fs-an-restarted" data-testid="run-restarted">
                        {restarted[r.step.id] === 'restarted'
                          ? 'Restarted after reload'
                          : 'Recomputed after reload'}
                      </span>
                    )}
                  </td>
                  <td title={names.join(', ')}>
                    {names.length === 1
                      ? middleEllipsis(names[0] ?? '', 28)
                      : `${names.length} samples`}
                  </td>
                  <td
                    className="fs-num"
                    title={
                      r.result?.n_total && r.result.n_total > r.result.n_used
                        ? `Computed on ${r.result.n_used.toLocaleString()} of ${r.result.n_total.toLocaleString()} events`
                        : undefined
                    }
                  >
                    {r.result
                      ? r.result.n_total && r.result.n_total > r.result.n_used
                        ? `${r.result.n_used.toLocaleString()} of ${r.result.n_total.toLocaleString()}`
                        : r.result.n_used.toLocaleString()
                      : '-'}
                  </td>
                  <td className="fs-num">
                    {(() => {
                      const res = results[r.step.id]
                      if (r.status === 'running' || r.status === 'pending')
                        return <RunProgress stepId={r.step.id} name={r.step.name} compact />
                      const ms = timings[r.step.id] ?? stepDuration(r.step)
                      if (res?.kind === 'analysis' && res.cached)
                        return (
                          <span title="Restored from the saved result; not recomputed">
                            {ms === undefined ? 'saved' : formatDuration(ms)}
                          </span>
                        )
                      return formatDuration(ms)
                    })()}
                  </td>
                  <td className="fs-an-actions">
                    <button
                      type="button"
                      className="fs-an-iconbtn"
                      aria-label={`Re-run ${r.step.name}`}
                      title="Re-run with the same settings"
                      disabled={busy !== null || r.status === 'running'}
                      onClick={() => ask(r, true)}
                    >
                      <RotateCcw size={14} />
                    </button>
                    <button
                      type="button"
                      className="fs-an-iconbtn"
                      aria-label={`Delete ${r.step.name}`}
                      title="Delete run and its parameters"
                      disabled={busy !== null || r.status === 'running'}
                      onClick={() => ask(r, false)}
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
      {(() => {
        const failed = runs.find((r) => r.status === 'error')
        return failed ? (
          <RunError
            message={`${failed.step.name} failed: ${engineMessage(failed.error ?? 'A run failed.')}`}
            retryLabel={`Retry ${failed.step.name}`}
            busy={busy !== null}
            onRetry={() => void rerun(failed)}
          />
        ) : null
      })()}
      {error && <RunError message={error} />}
      {refused && (
        <button
          type="button"
          className="fs-an-btn"
          data-testid="run-use-size"
          disabled={busy !== null}
          onClick={() => void rerun(refused.run, refused.suggest)}
        >
          Re-run with {refused.suggest.toLocaleString()} events
        </button>
      )}
      {confirm && (
        <ConfirmDelete
          run={confirm.run}
          rerun={confirm.rerun}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const { run, rerun: again } = confirm
            setConfirm(null)
            if (again) void rerun(run)
            else remove(run)
          }}
        />
      )}
    </section>
  )
}

function ConfirmDelete({
  run,
  rerun,
  onCancel,
  onConfirm,
}: {
  run: Run
  rerun: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const doc = useWorkspace((s) => s.doc)
  const dep = runDependents(doc, run.step.id)
  const n = dep.gates.length + dep.nested
  const all = [...dep.gates, ...dep.nestedGates]
  return (
    <Modal
      title={rerun ? `Re-run “${run.step.name}”?` : `Delete “${run.step.name}”?`}
      onClose={onCancel}
    >
      <div className="fs-modal-body" data-testid="run-delete-confirm">
        {rerun && (
          <p>
            Re-running replaces the run. With the same settings and seed it gives the same clusters,
            so its gates are kept; gates of clusters or parameters that no longer exist afterwards
            are deleted.
          </p>
        )}
        {dep.columns.length > 0 && (
          <>
            <p>{rerun ? 'Derived parameters recomputed:' : 'Derived parameters removed:'}</p>
            <ul className="fs-an-deplist">
              {dep.columns.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </>
        )}
        {n > 0 && (
          <>
            <p>
              {`${n} gate${n === 1 ? '' : 's'} ${rerun ? 'depend on it' : 'deleted'}`}
              {dep.nested > 0
                ? ` (including ${dep.nested} sub-gate${dep.nested === 1 ? '' : 's'})`
                : ''}
              :
            </p>
            <ul className="fs-an-deplist">
              {all.slice(0, 12).map((g) => (
                <li key={g.id}>{g.path}</li>
              ))}
              {all.length > 12 && <li>and {all.length - 12} more</li>}
            </ul>
          </>
        )}
        <p className="fs-hint">
          {rerun
            ? 'One undo brings back the previous run and all its gates.'
            : 'One undo brings the run and its gates back together.'}
        </p>
      </div>
      <div className="fs-modal-actions">
        <span className="fsx-spacer" />
        <button type="button" className="fsx-btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="fsx-btn fsx-btn-danger" onClick={onConfirm}>
          {rerun ? 'Re-run' : 'Delete run'}
        </button>
      </div>
    </Modal>
  )
}

/**
 * A run restarted after a reload is computed by the runtime without a start time of its own: its
 * progress gives one, and the time it took is stored on the run when it is done (no undo step), so
 * the Time column reads like that of any other run.
 */
function useRestartTimes(runs: Run[]) {
  const progress = useSteps((s) => s.progress)
  const restarted = useSteps((s) => s.restarted)
  const started = useRef(new Map<string, number>())
  for (const [id, p] of Object.entries(progress))
    if (restarted[id] && p && !started.current.has(id)) started.current.set(id, p.startedAt)
  const doneKey = runs
    .filter((r) => r.status === 'ready' && started.current.has(r.step.id))
    .map((r) => r.step.id)
    .join(',')
  useEffect(() => {
    const ws = useWorkspace.getState()
    for (const id of doneKey ? doneKey.split(',') : []) {
      const at = started.current.get(id)
      started.current.delete(id)
      const step = ws.doc.steps[id]
      if (at === undefined || !step || stepDuration(step) !== undefined) continue
      const summary = (step.summary ?? {}) as Record<string, unknown>
      // amend of a key with no history entry: the document changes, undo does not see it
      ws.dispatch(
        { type: 'updateStep', id, summary: { ...summary, durationMs: Date.now() - at } },
        `run-time:${id}`,
        { amend: true },
      )
    }
  }, [doneKey])
}
