import { useWorkspace } from '@flowstate/state'
import { Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cancelStep, useSteps } from '../../runtime/steps'
import {
  displayFraction,
  type Eta,
  FIT_END,
  formatDuration,
  LABEL_END,
  labelRatio,
  progressPercent,
  progressStage,
  runRemainingSeconds,
  smoothEta,
  stepKind,
} from './lib'

/** Live progress of one analysis step: percentage, elapsed and remaining time, and Cancel. */
export function RunProgress({
  stepId,
  name,
  compact = false,
}: {
  stepId: string
  name: string
  compact?: boolean
}) {
  const progress = useSteps((s) => s.progress[stepId])
  const status = useSteps((s) => s.status[stepId])
  // the run this one waits for: the one computing now (runs go one at a time)
  const ahead = useSteps((s) => Object.keys(s.status).find((id) => s.status[id] === 'running'))
  const aheadName = useWorkspace((s) =>
    ahead && ahead !== stepId ? s.doc.steps[ahead]?.name : null,
  )
  const kind = useWorkspace((s) => {
    const st = s.doc.steps[stepId]
    return st ? stepKind(st) : null
  })
  const ratio = useWorkspace((s) => {
    const st = s.doc.steps[stepId]
    return st ? labelRatio(st, (id) => s.doc.samples[id]?.nEvents ?? 0) : 0
  })
  // when labelling started (its own rate gives the time left in it)
  const labelAt = useRef<number | null>(null)
  // when the summary after labelling started
  const tailAt = useRef<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])
  const queued = !progress && status !== 'running'
  // the bar weighs each phase by its expected length (labelling a large run is long)
  const pct = progress ? progressPercent(displayFraction(progress.fraction, ratio)) : 0
  const elapsed = progress ? now - progress.startedAt : 0
  const stage = progress ? progressStage(kind, progress.fraction) : ''
  const finishing = stage === 'Finishing…'
  const eta = useRef<Eta | null>(null)
  if (!progress || progress.fraction < FIT_END) labelAt.current = null
  else labelAt.current ??= now
  if (!progress || progress.fraction < LABEL_END) tailAt.current = null
  else tailAt.current ??= now
  const labelMs = labelAt.current === null ? 0 : (tailAt.current ?? now) - labelAt.current
  const raw =
    progress && !finishing
      ? runRemainingSeconds(
          progress.fraction,
          elapsed,
          ratio,
          labelMs,
          tailAt.current === null ? 0 : now - tailAt.current,
        )
      : null
  const last = eta.current
  if (last?.at !== now) eta.current = smoothEta(last, raw, now)
  const left = eta.current?.s ?? null
  const label = queued
    ? aheadName
      ? `Queued behind ${aheadName}; cancel that run to start this one sooner`
      : 'Waiting for the run before it'
    : !progress
      ? 'Starting…'
      : finishing
        ? `Finishing… · ${formatDuration(elapsed)} elapsed`
        : `${stage} · ${pct.toFixed(pct < 10 ? 1 : 0)}% · ${formatDuration(elapsed)} elapsed${
            left !== null ? ` · about ${formatDuration(left * 1000)} left` : ''
          }`
  return (
    <div className={compact ? 'fs-an-runprog fs-an-runprog-compact' : 'fs-an-runprog'}>
      <div
        className="fs-an-meter"
        role="progressbar"
        aria-label={`Progress of ${name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={queued ? undefined : pct}
        aria-valuetext={label}
      >
        <span className="fs-an-meterfill" style={{ width: `${queued ? 0 : pct}%` }} />
      </div>
      <span className="fs-an-muted fs-num" data-testid="run-progress-text">
        {label}
      </span>
      <button
        type="button"
        className="fs-an-btn fs-an-btn-quiet"
        aria-label={`Cancel ${name}`}
        onClick={() => cancelStep(stepId)}
      >
        <Square size={12} /> Cancel
      </button>
    </div>
  )
}
