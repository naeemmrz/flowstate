import type { CompSpec } from '@flowstate/schemas'
import type { CompDoc, SampleDoc, WorkspaceDoc } from '@flowstate/state'
import { canApply } from './spillover'

export type CompMode = 'acquisition' | 'none' | 'edit'
export type ChannelFilter = 'both' | 'area' | 'height'

export const specKey = (s: CompSpec): string =>
  JSON.stringify([s.detectors, s.values.map((v) => Math.round(v * 1e9))])

export const groupSamples = (doc: WorkspaceDoc, groupId: string): SampleDoc[] =>
  Object.values(doc.samples).filter((s) => s.groupId === groupId)

/** One unique acquisition matrix in a group and the samples that carry it. */
export interface AcqVariant {
  key: string
  spec: CompSpec
  sampleIds: string[]
}

/** Identical acquisition matrices of a group's samples collapse into one variant. */
export function acquisitionVariants(samples: SampleDoc[]): AcqVariant[] {
  const out = new Map<string, AcqVariant>()
  for (const s of samples) {
    if (!s.spillover) continue
    const key = specKey(s.spillover)
    const v = out.get(key)
    if (v) v.sampleIds.push(s.id)
    else out.set(key, { key, spec: s.spillover, sampleIds: [s.id] })
  }
  return [...out.values()]
}

/** What the group is doing now: every sample uncompensated, every sample on its acquisition matrix, or a custom matrix. */
export function groupMode(doc: WorkspaceDoc, samples: SampleDoc[]): CompMode {
  const used = samples.map((s) => (s.compensationId ? doc.compensations[s.compensationId] : null))
  if (used.every((c) => !c)) return 'none'
  const allAcq = samples.every((s, i) => {
    const c = used[i]
    return c && s.spillover && specKey(c.spec) === specKey(s.spillover)
  })
  return allAcq ? 'acquisition' : 'edit'
}

/** Matrices other than acquisition ones: those used by the group first, then the rest. */
export function customMatrices(
  doc: WorkspaceDoc,
  samples: SampleDoc[],
): { used: CompDoc[]; other: CompDoc[] } {
  const usedIds = new Set(samples.map((s) => s.compensationId).filter((x): x is string => !!x))
  const acqKeys = new Set(samples.flatMap((s) => (s.spillover ? [specKey(s.spillover)] : [])))
  const all = doc.compensationOrder
    .map((id) => doc.compensations[id])
    .filter((c): c is CompDoc => !!c)
    // an acquisition-origin doc whose spec is a variant of this group is shown as that variant
    .filter((c) => !(c.origin === 'acquisition' && acqKeys.has(specKey(c.spec))))
  return {
    used: all.filter((c) => usedIds.has(c.id)),
    other: all.filter((c) => !usedIds.has(c.id) && c.origin !== 'acquisition'),
  }
}

/** An existing acquisition-origin matrix equal to `spec`, so switching back to acquisition reuses it. */
export const findAcquisitionDoc = (doc: WorkspaceDoc, spec: CompSpec): CompDoc | undefined =>
  Object.values(doc.compensations).find(
    (c) => c.origin === 'acquisition' && specKey(c.spec) === specKey(spec),
  )

export function dateName(groupName: string, existing: string[], now = new Date()): string {
  const base = `${now.toISOString().slice(0, 10)} - ${groupName}`
  if (!existing.includes(base)) return base
  for (let i = 2; ; i++) if (!existing.includes(`${base} (${i})`)) return `${base} (${i})`
}

const isArea = (n: string) => /-A$/.test(n)
const isHeight = (n: string) => /-H$/.test(n)

/** Indices of the detectors shown for a Height/Area filter; names with neither suffix always stay. */
export function visibleDetectors(detectors: string[], f: ChannelFilter): number[] {
  const keep = (n: string) =>
    f === 'both' || (f === 'area' ? !isHeight(n) || isArea(n) : !isArea(n) || isHeight(n))
  return detectors.flatMap((d, i) => (keep(d) ? [i] : []))
}

export { canApply }
