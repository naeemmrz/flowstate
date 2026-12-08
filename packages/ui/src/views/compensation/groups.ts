import type { CompSpec } from '@flowstate/schemas'
import type { CompDoc, SampleDoc, WorkspaceDoc } from '@flowstate/state'
import { canApply, isIdentity } from './spillover'

export type CompMode = 'acquisition' | 'none' | 'edit'
export type ChannelFilter = 'both' | 'area' | 'height'

export const specKey = (s: CompSpec): string =>
  JSON.stringify([s.detectors, s.values.map((v) => Math.round(v * 1e9))])

export const groupSamples = (doc: WorkspaceDoc, groupId: string): SampleDoc[] =>
  Object.values(doc.samples).filter((s) => s.groupId === groupId)

/** One unique spillover matrix from the file in a group and the samples that carry it. */
export interface AcqVariant {
  key: string
  spec: CompSpec
  sampleIds: string[]
}

/** Identical spillover matrices from the files of a group's samples collapse into one variant. */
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

/** What the group is doing now: every sample uncompensated, every sample on its spillover matrix from the file, or a custom matrix. */
export function groupMode(doc: WorkspaceDoc, samples: SampleDoc[]): CompMode {
  const used = samples.map((s) => (s.compensationId ? doc.compensations[s.compensationId] : null))
  if (used.every((c) => !c)) return 'none'
  const allAcq = samples.every((s, i) => {
    const c = used[i]
    // a pasted or edited matrix with the file's values is still that matrix, not the file's: the
    // mode, the badge and the override box then agree on what the data use
    return (
      c && c.origin === 'acquisition' && s.spillover && specKey(c.spec) === specKey(s.spillover)
    )
  })
  return allAcq ? 'acquisition' : 'edit'
}

/** A matrix listed under a group in the compensation tree. */
export interface GroupEntry {
  key: string
  label: string
  kind: 'acq' | 'doc'
  spec: CompSpec
  docId: string | null
  /** Acquisition: samples carrying this matrix. Document: group samples it is applied to. */
  sampleIds: string[]
  /** Group samples whose data currently use this matrix. */
  inUse: boolean
}

const isAcqDoc = (c: CompDoc | undefined): boolean => c?.origin === 'acquisition'

/**
 * The part of a name after the prefix every name of the group shares, cut at a separator, so
 * "240611_EXP07_D07_Compensation_BL1-A" reads "Compensation_BL1-A" in a group of runs of one day.
 */
export function distinctPart(name: string, all: readonly string[]): string {
  if (all.length < 2) return name
  let n = all.reduce(
    (m, x) => {
      let i = 0
      while (i < m && i < x.length && x[i] === (all[0] as string)[i]) i++
      return i
    },
    (all[0] as string).length,
  )
  while (n > 0 && !/[_\-\s.]/.test(name[n - 1] ?? '')) n--
  const rest = name.slice(n)
  return rest.length >= 3 ? rest : name
}

/**
 * Tree label of a spillover matrix from the file. When only some samples of the group carry it
 * (several different matrices, or some removed) it is named after those samples, so the name
 * stays the same when another matrix is deleted and says which samples it belongs to. Names lose
 * the prefix the whole group shares (`groupNames`), and a matrix that changes nothing ends in
 * "· identity".
 */
export function fileMatrixLabel(
  sampleNames: string[],
  partial: boolean,
  opts: { groupNames?: readonly string[]; identity?: boolean } = {},
): string {
  const what = 'Spillover matrix from the file'
  const ident = opts.identity ? ' · identity' : ''
  if (!partial) return `${what}${ident}`
  const names = sampleNames.map((n) => distinctPart(n, opts.groupNames ?? []))
  const shown = names.slice(0, 2).join(', ')
  const more = names.length - 2
  return `${what} (${shown}${more > 0 ? ` +${more}` : ''})${ident}`
}

/** Samples whose spillover matrix from the file was removed by the user (its keywords still hold it). */
export const removedSpillover = (samples: SampleDoc[]): SampleDoc[] =>
  samples.filter((s) => !s.spillover && s.spilloverRemoved)

/**
 * The matrices of a group, acquisition first: one entry per unique spillover matrix from the file, then the
 * group's edited/imported matrices, then shared matrices (no group, or computed from controls) and
 * any other matrix a sample of the group uses.
 */
export function groupEntries(doc: WorkspaceDoc, groupId: string): GroupEntry[] {
  const samples = groupSamples(doc, groupId)
  const variants = acquisitionVariants(samples)
  const usedBy = (pred: (c: CompDoc | undefined) => boolean) =>
    samples.filter((s) => pred(s.compensationId ? doc.compensations[s.compensationId] : undefined))
  const acq = variants.map<GroupEntry>((v) => {
    const users = usedBy((c) => isAcqDoc(c) && !!c && specKey(c.spec) === v.key).filter((s) =>
      v.sampleIds.includes(s.id),
    )
    return {
      key: `acq:${v.key}`,
      label: fileMatrixLabel(
        v.sampleIds.map((id) => doc.samples[id]?.name ?? id),
        v.sampleIds.length < samples.length,
        { groupNames: samples.map((s) => s.name), identity: isIdentity(v.spec) },
      ),
      kind: 'acq',
      spec: v.spec,
      docId: null,
      sampleIds: v.sampleIds,
      inUse: users.length > 0,
    }
  })
  const usedIds = new Set(samples.map((s) => s.compensationId).filter((x): x is string => !!x))
  const docs = doc.compensationOrder
    .map((id) => doc.compensations[id])
    .filter((c): c is CompDoc => !!c && !isAcqDoc(c))
    .filter(
      (c) =>
        c.groupId === groupId ||
        c.groupId === undefined ||
        // Computed from controls: made to be applied to the other groups.
        c.origin === 'controls' ||
        usedIds.has(c.id),
    )
  const own = docs.map<GroupEntry>((c) => {
    const users = samples.filter((s) => s.compensationId === c.id).map((s) => s.id)
    return {
      key: `doc:${c.id}`,
      label: c.name,
      kind: 'doc',
      spec: c.spec,
      docId: c.id,
      sampleIds: users,
      inUse: users.length > 0,
    }
  })
  return [...acq, ...own]
}

/**
 * The sample the preview plots show: the user's pick, else the selected sample or the first one,
 * taken from the samples the matrix belongs to (carry it, or use it) when there are any.
 */
export function previewSampleFor(
  entry: GroupEntry | undefined,
  compatible: SampleDoc[],
  pick: string | null,
  selected: string | null,
): SampleDoc | undefined {
  const own = entry?.sampleIds.length
    ? compatible.filter((s) => entry.sampleIds.includes(s.id))
    : []
  const pool = own.length ? own : compatible
  return compatible.find((s) => s.id === pick) ?? pool.find((s) => s.id === selected) ?? pool[0]
}

/** What each sample of a group uses, by tree label, with how many samples use it. */
export function groupUsage(
  doc: WorkspaceDoc,
  samples: SampleDoc[],
  entries: GroupEntry[],
): { label: string; count: number }[] {
  const out = new Map<string, number>()
  for (const s of samples) {
    const c = s.compensationId ? doc.compensations[s.compensationId] : undefined
    let label = 'No compensation'
    if (c) {
      const e = isAcqDoc(c)
        ? entries.find((x) => x.kind === 'acq' && specKey(x.spec) === specKey(c.spec))
        : entries.find((x) => x.docId === c.id)
      label = e?.label ?? c.name
    }
    out.set(label, (out.get(label) ?? 0) + 1)
  }
  return [...out].map(([label, count]) => ({ label, count }))
}

/** An existing acquisition-origin matrix equal to `spec`, so switching back to acquisition reuses it. */
export const findAcquisitionDoc = (doc: WorkspaceDoc, spec: CompSpec): CompDoc | undefined =>
  Object.values(doc.compensations).find(
    (c) => c.origin === 'acquisition' && specKey(c.spec) === specKey(spec),
  )

/** Every matrix can be deleted except the instrument's spillover matrix from the file (from $SPILLOVER). */
export const canDeleteComp = (c: CompDoc | undefined): c is CompDoc =>
  !!c && c.origin !== 'acquisition'

/**
 * Where the samples using a matrix go when it is deleted: back to their own spillover matrix from the file
 * (created when no matching one exists yet), or uncompensated when the file carries none.
 */
export function deleteFallback(
  doc: WorkspaceDoc,
  compId: string,
  makeId: () => string,
): { fallback: Record<string, string | null>; add: CompDoc[] } {
  const fallback: Record<string, string | null> = {}
  const add: CompDoc[] = []
  const users = Object.values(doc.samples).filter((s) => s.compensationId === compId)
  for (const s of users) {
    if (!s.spillover) {
      fallback[s.id] = null
      continue
    }
    const key = specKey(s.spillover)
    const hit =
      add.find((c) => specKey(c.spec) === key) ??
      Object.values(doc.compensations).find(
        (c) => c.id !== compId && c.origin === 'acquisition' && specKey(c.spec) === key,
      )
    if (hit) fallback[s.id] = hit.id
    else {
      const c: CompDoc = {
        id: makeId(),
        name: `${s.name} (acquisition)`,
        spec: s.spillover,
        origin: 'acquisition',
      }
      add.push(c)
      fallback[s.id] = c.id
    }
  }
  return { fallback, add }
}

const ymd = (now: Date) =>
  `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`

/** `YYYYMMDD_<how>` (edited, pasted, imported), with `_2`, `_3`, ... when that name is taken. */
export function datedName(
  how: 'edited' | 'pasted' | 'imported',
  existing: string[],
  now = new Date(),
): string {
  const base = `${ymd(now)}_${how}`
  if (!existing.includes(base)) return base
  for (let i = 2; ; i++) if (!existing.includes(`${base}_${i}`)) return `${base}_${i}`
}

/** `YYYYMMDD_edited`, with `_2`, `_3`, ... when that name is taken. */
export const editedName = (existing: string[], now = new Date()): string =>
  datedName('edited', existing, now)

/** `From controls YYYYMMDD`, with ` (2)`, ` (3)`, ... when that name is taken. */
export function controlsName(existing: string[], now = new Date()): string {
  const base = `From controls ${ymd(now)}`
  if (!existing.includes(base)) return base
  for (let i = 2; ; i++) if (!existing.includes(`${base} (${i})`)) return `${base} (${i})`
}

/** Header label for a detector: name plus its marker/fluorophore ($PnS) when the files carry one. */
export function detectorLabels(samples: SampleDoc[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of samples)
    for (const p of s.params)
      if (p.stain?.trim() && p.stain !== p.name && !out[p.name]) out[p.name] = p.stain.trim()
  return out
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

/** How many of a group's samples use a matrix: none, some, or all that can (have its detectors). */
export function matrixUse(
  samples: SampleDoc[],
  comp: { id: string; spec: CompSpec },
): { using: number; eligible: number; state: 'none' | 'some' | 'all' } {
  const eligible = samples.filter((s) => canApply(comp.spec, s.params)).length
  const using = samples.filter((s) => s.compensationId === comp.id).length
  return {
    using,
    eligible,
    state: using === 0 ? 'none' : using >= eligible ? 'all' : 'some',
  }
}
