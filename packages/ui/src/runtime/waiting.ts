import { descendants, type StepDoc, useWorkspace, type WorkspaceDoc } from '@flowstate/state'
import { useMemo } from 'react'
import { type StepStatus, useSteps } from './stepsStore'

type DocSteps = Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'steps' | 'stepOrder'>

/** A run whose derived parameters a population needs and that has no result (yet). */
export interface WaitingRun {
  /** Id and name of the run. */
  id: string
  run: string
  /** The run failed: its numbers will not come on their own. */
  failed: boolean
}

const NONE: ReadonlyMap<string, WaitingRun> = new Map()

/**
 * Populations whose numbers are not available because a run they depend on (the gate is bound to
 * it or uses its parameters) is not ready: the engine counts 0 events for them meanwhile. Keyed by
 * gate id; sub-gates of such a gate are included.
 */
export function waitingGates(
  doc: DocSteps,
  status: Record<string, StepStatus>,
): ReadonlyMap<string, WaitingRun> {
  const open = doc.stepOrder.flatMap((id) => {
    const s = doc.steps[id]
    return s && status[id] !== 'ready' ? [s] : []
  })
  if (open.length === 0) return NONE
  const out = new Map<string, WaitingRun>()
  for (const gid of doc.groupOrder) {
    const g = doc.groups[gid]
    if (!g) continue
    for (const id of g.gateOrder) {
      const gate = g.gates[id]
      if (!gate || out.has(id)) continue
      const s = open.find(
        (x) => gate.stepId === x.id || gate.dims.some((d) => x.columns.includes(d.param)),
      )
      if (!s) continue
      const w = { id: s.id, run: s.name, failed: status[s.id] === 'error' }
      out.set(id, w)
      for (const d of descendants(g.gates, id)) if (!out.has(d)) out.set(d, w)
    }
  }
  return out
}

/** Gates waiting for a run, live (see `waitingGates`). */
export function useWaitingGates(): ReadonlyMap<string, WaitingRun> {
  const doc = useWorkspace((s) => s.doc)
  const status = useSteps((s) => s.status)
  return useMemo(() => waitingGates(doc, status), [doc, status])
}

/** Text for a population whose run has no result yet. */
export const waitingText = (w: WaitingRun): string =>
  w.failed ? `${w.run} failed: no numbers for this population` : `Waiting for ${w.run}`

/** Runs the populations wait for: changes when one finishes (the numbers computed meanwhile are stale). */
export const waitingSignature = (w: ReadonlyMap<string, WaitingRun>): string =>
  [...new Set([...w.values()].map((x) => x.id))].sort().join(',')

/** Does `later` use a derived parameter of `earlier` (so it must wait for it)? */
function uses(later: StepDoc, earlier: StepDoc): boolean {
  if (earlier.kind !== 'analysis') return true
  const req = JSON.stringify(later.request)
  return earlier.columns.some((c) => req.includes(JSON.stringify(c)))
}

/**
 * Order in which the document's steps are replayed after a load: runs that gates depend on (cluster
 * gates) first, so their populations return as soon as possible, but never ahead of a step the
 * run needs (a quality check, normalisation, or a run whose parameters it uses).
 */
export function replayOrder(doc: DocSteps): string[] {
  const wanted = new Set<string>()
  for (const gid of doc.groupOrder) {
    const g = doc.groups[gid]
    for (const gate of Object.values(g?.gates ?? {})) {
      for (const id of doc.stepOrder) {
        const s = doc.steps[id]
        if (s && (gate.stepId === id || gate.dims.some((d) => s.columns.includes(d.param))))
          wanted.add(id)
      }
    }
  }
  if (wanted.size === 0) return doc.stepOrder
  const first: string[] = []
  const rest: string[] = []
  for (const id of doc.stepOrder) {
    const s = doc.steps[id]
    const free = s && wanted.has(id) && s.kind === 'analysis'
    if (free && rest.every((r) => !doc.steps[r] || !uses(s, doc.steps[r] as StepDoc)))
      first.push(id)
    else rest.push(id)
  }
  return [...first, ...rest]
}
