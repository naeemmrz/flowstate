import { newId, useWorkspace, type WorkspaceDoc } from '@flowstate/state'
import { removeStep, runStep } from '../../runtime'
import { type QcForm, qcParams, samplesMissingParam } from './qcLib'

/** Run QC (the derived column is always called `QC`). A new run replaces earlier QC steps for the same samples. */
export async function runQc(sampleIds: string[], form: QcForm): Promise<void> {
  const doc = useWorkspace.getState().doc
  for (const id of doc.stepOrder) {
    const st = doc.steps[id]
    if (st?.kind === 'qc' && st.sampleIds.some((s) => sampleIds.includes(s))) removeStep(id)
  }
  await runStep('qc', 'QC', sampleIds, { params: qcParams(form) })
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
