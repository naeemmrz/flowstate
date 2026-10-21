import {
  newId,
  type StepDoc,
  type StepKind,
  useWorkspace,
  type WorkspaceDoc,
} from '@flowstate/state'
import { removeStep, runStep, stepsIdle } from '../../runtime'
import { type QcForm, qcParams, samplesMissingParam } from './qcLib'

/**
 * Run a step; if it fails, take the failed step back out of the document (so its error is reported
 * once, by the caller, and the tool can be run again) and rethrow.
 */
export async function runStepOrDiscard(
  kind: StepKind,
  name: string,
  sampleIds: string[],
  request: Record<string, unknown>,
): Promise<string> {
  const before = new Set(useWorkspace.getState().doc.stepOrder)
  try {
    return await runStep(kind, name, sampleIds, request)
  } catch (e) {
    for (const id of useWorkspace.getState().doc.stepOrder) if (!before.has(id)) removeStep(id)
    await stepsIdle()
    throw e
  }
}

/**
 * Run QC (the derived column is always called `QC`). A new run replaces earlier QC steps for the
 * same samples; samples of an earlier step that are not re-run keep their report. If the new run
 * fails, the earlier steps are put back so the previous report stays.
 */
export async function runQc(sampleIds: string[], form: QcForm): Promise<void> {
  const doc = useWorkspace.getState().doc
  const old: StepDoc[] = doc.stepOrder
    .map((id) => doc.steps[id])
    .filter(
      (st): st is StepDoc => st?.kind === 'qc' && st.sampleIds.some((s) => sampleIds.includes(s)),
    )
  for (const st of old) removeStep(st.id)
  try {
    await runStepOrDiscard('qc', 'QC', sampleIds, { params: qcParams(form) })
  } catch (e) {
    for (const st of old) useWorkspace.getState().dispatch({ type: 'addStep', step: st })
    await stepsIdle()
    throw e
  }
  for (const st of old) {
    const rest = st.sampleIds.filter((s) => !sampleIds.includes(s))
    if (rest.length > 0) await runStep('qc', 'QC', rest, st.request)
  }
}

/** Samples in the same group as `sampleId` (document order); all samples when it has none. */
export function groupSamples(doc: WorkspaceDoc, sampleId: string | undefined): string[] {
  const gid = sampleId ? doc.samples[sampleId]?.groupId : undefined
  const ids = doc.sampleOrder.filter((id) => doc.samples[id] && doc.samples[id]?.groupId === gid)
  return gid && ids.length > 0 ? ids : doc.sampleOrder.filter((id) => doc.samples[id])
}

export const groupOf = (doc: WorkspaceDoc, sampleId: string): string | null =>
  doc.samples[sampleId]?.groupId ?? null

/**
 * Add a 1-D range gate on a derived parameter to a sample's group. Returns a message when it cannot
 * (or need not) be added, because a gate on a column that some group members lack would break their counts.
 */
export function addRangeGate(
  sampleId: string,
  name: string,
  param: string,
  x: [number | null, number | null],
): { ok: boolean; message: string } {
  const ws = useWorkspace.getState()
  const gid = groupOf(ws.doc, sampleId)
  const group = gid ? ws.doc.groups[gid] : undefined
  if (!gid || !group) return { ok: false, message: 'Sample has no group' }
  const missing = samplesMissingParam(ws.doc, gid, param)
  if (missing.length > 0) {
    const names = missing.map((m) => ws.doc.samples[m]?.name ?? m).join(', ')
    return {
      ok: false,
      message: `Run this step on every sample in “${group.name}” first. Missing for: ${names}.`,
    }
  }
  if (Object.values(group.gates).some((g) => g.name === name && g.parent === null)) {
    return { ok: false, message: `“${group.name}” already has a gate named “${name}”.` }
  }
  ws.dispatch({
    type: 'addGate',
    groupId: gid,
    gate: {
      id: newId(),
      name,
      parent: null,
      dims: [{ param, transform: { type: 'linear' } }],
      shape: { kind: 'range', x },
    },
  })
  return { ok: true, message: `Added gate “${name}” to ${group.name}.` }
}
