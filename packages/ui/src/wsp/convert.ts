import type { Gate, Shape } from '@flowstate/schemas'
import {
  type Command,
  type CompDoc,
  DEFAULT_GROUP_ID,
  type GateDoc,
  newId,
  type SampleDoc,
  type WorkspaceDoc,
} from '@flowstate/state'
import type { ImportedSample, ImportedWorkspace } from './types'

/** A workspace sample paired with the document sample that holds its events. */
export interface Pair {
  imported: ImportedSample
  docSampleId: string
}

export interface VerifyTarget {
  docSampleId: string
  sampleName: string
  expectedTotal: number | null
  populations: { gateId: string; path: string; expected: number | null }[]
}

export interface ImportPlan {
  commands: Command[]
  verify: VerifyTarget[]
  /** Things that could not be represented; shown to the user, never dropped silently. */
  notes: string[]
}

const stable = (v: unknown): string => JSON.stringify(v)

/** FlowJo's catch-all group; every sample is in it, so it never decides where a sample goes. */
const isAll = (name: string) => /^all samples$/i.test(name.trim())

export function groupNameOf(s: ImportedSample): string | null {
  return s.groups.find((g) => !isAll(g)) ?? null
}

function remapShape(shape: Shape, map: (oldId: string) => string | undefined): Shape | null {
  if (shape.kind !== 'boolean') return shape
  const operands: string[] = []
  for (const o of shape.operands) {
    const n = map(o)
    if (!n) return null
    operands.push(n)
  }
  return { ...shape, operands }
}

/**
 * Turn imported samples into document commands.
 *
 * FlowJo keeps a complete population tree per sample. FlowState keeps one gate tree per group and
 * per-sample overrides, so: the first sample of each group defines the group gates; other samples are
 * aligned to them by population path; where a sample's geometry differs it becomes a tailored gate.
 * Gate ids are remapped to fresh ids everywhere (parents, boolean operands).
 */
export function planImport(
  imp: ImportedWorkspace,
  pairs: Pair[],
  doc: WorkspaceDoc,
  makeId: () => string = newId,
): ImportPlan {
  const commands: Command[] = []
  const notes: string[] = []
  const verify: VerifyTarget[] = []

  // 1. groups
  const groupKey = (p: Pair) =>
    groupNameOf(p.imported) ?? (imp.format === 'gating-ml' ? imp.workspace_name : null)
  const groupIds = new Map<string, string>()
  const existingByName = new Map(Object.values(doc.groups).map((g) => [g.name, g.id]))
  for (const p of pairs) {
    const name = groupKey(p)
    if (!name || groupIds.has(name)) continue
    const existing = existingByName.get(name)
    if (existing && existing !== DEFAULT_GROUP_ID) {
      groupIds.set(name, existing)
      notes.push(
        `Group "${name}" already exists; its gates were left unchanged and the new gates were added.`,
      )
    } else {
      const id = makeId()
      groupIds.set(name, id)
      commands.push({ type: 'addGroup', id, name })
    }
  }
  const targetGroup = (p: Pair): string => {
    const n = groupKey(p)
    return (n && groupIds.get(n)) || DEFAULT_GROUP_ID
  }

  // 2. move samples into their groups
  const byGroup = new Map<string, Pair[]>()
  for (const p of pairs) {
    const gid = targetGroup(p)
    byGroup.set(gid, [...(byGroup.get(gid) ?? []), p])
  }
  for (const [gid, members] of byGroup) {
    if (gid !== DEFAULT_GROUP_ID) {
      commands.push({
        type: 'moveSamples',
        sampleIds: members.map((m) => m.docSampleId),
        groupId: gid,
      })
    }
  }

  // 3. gates per group, aligned by population path
  for (const [gid, members] of byGroup) {
    const base = members[0]
    if (!base) continue
    const pathToNew = new Map<string, string>()
    const baseOldToNew = new Map<string, string>()
    const gates: GateDoc[] = []
    for (const g of base.imported.gates) {
      const id = makeId()
      pathToNew.set(g.path, id)
      baseOldToNew.set(g.gate.id, id)
    }
    for (const g of base.imported.gates) {
      const id = pathToNew.get(g.path) as string
      const shape = remapShape(g.gate.shape, (o) => baseOldToNew.get(o))
      if (!shape) {
        notes.push(
          `Gate "${g.path}" refers to a population that could not be resolved and was skipped.`,
        )
        continue
      }
      const parent = g.gate.parent ? (baseOldToNew.get(g.gate.parent) ?? null) : null
      if (g.gate.parent && !parent) {
        notes.push(`Gate "${g.path}" has an unresolved parent and was skipped.`)
        continue
      }
      gates.push({ id, name: g.gate.name, parent, dims: g.gate.dims, shape })
    }
    if (gates.length > 0) commands.push({ type: 'addGates', groupId: gid, gates })
    const kept = new Set(gates.map((g) => g.id))

    // other samples: tailor where geometry differs
    for (const m of members.slice(1)) {
      const oldToNew = new Map<string, string>()
      for (const g of m.imported.gates) {
        const id = pathToNew.get(g.path)
        if (id) oldToNew.set(g.gate.id, id)
        else
          notes.push(
            `Population "${g.path}" exists only in sample "${m.imported.name}" and was not imported (group gates are shared).`,
          )
      }
      for (const g of m.imported.gates) {
        const id = pathToNew.get(g.path)
        if (!id || !kept.has(id)) continue
        const shape = remapShape(g.gate.shape, (o) => oldToNew.get(o))
        if (!shape) continue
        const baseGate = gates.find((x) => x.id === id)
        if (!baseGate) continue
        if (stable(baseGate.dims) !== stable(g.gate.dims)) {
          notes.push(
            `Gate "${g.path}" uses different axes or transforms in sample "${m.imported.name}"; the group definition was kept.`,
          )
          continue
        }
        if (stable(baseGate.shape) !== stable(shape)) {
          commands.push({
            type: 'tailorGate',
            groupId: gid,
            sampleId: m.docSampleId,
            gateId: id,
            shape,
          })
        }
      }
    }

    // plot views: show each population's first child with that child's axes
    const seenParents = new Set<string>()
    for (const g of gates) {
      const key = g.parent ?? 'root'
      if (seenParents.has(key) || g.dims.length === 0) continue
      seenParents.add(key)
      const [x, y] = g.dims
      if (!x) continue
      commands.push({
        type: 'setView',
        groupId: gid,
        popKey: key,
        view: {
          x,
          y: y ?? null,
          kind: y ? 'density' : 'histogram',
          xRange: null,
          yRange: null,
        },
      })
    }

    // verification targets (FlowJo expected counts by path)
    for (const m of members) {
      const populations = m.imported.gates
        .filter((g) => pathToNew.has(g.path) && kept.has(pathToNew.get(g.path) as string))
        .map((g) => ({
          gateId: pathToNew.get(g.path) as string,
          path: g.path,
          expected: m.imported.counts[g.gate.id] ?? g.expected_count ?? null,
        }))
      verify.push({
        docSampleId: m.docSampleId,
        sampleName: m.imported.name,
        expectedTotal: m.imported.expected_total,
        populations,
      })
    }
  }

  // 4. compensation (identical matrices are shared) and per-sample transforms
  const compByKey = new Map<string, string>()
  for (const p of pairs) {
    const c = p.imported.compensation
    if (c && c.detectors.length > 0) {
      const key = stable([c.detectors, c.values])
      let id = compByKey.get(key)
      if (!id) {
        id = makeId()
        compByKey.set(key, id)
        const comp: CompDoc = {
          id,
          name: c.name || `${p.imported.name} (FlowJo)`,
          spec: { detectors: c.detectors, values: c.values },
          origin: 'import',
        }
        commands.push({ type: 'addCompensation', comp })
      }
      commands.push({ type: 'assignCompensation', sampleIds: [p.docSampleId], compensationId: id })
    }
    for (const [param, spec] of Object.entries(p.imported.transforms)) {
      commands.push({ type: 'setSampleTransform', sampleId: p.docSampleId, param, spec })
    }
  }
  return { commands, verify, notes }
}

export type Match = { docSampleId: string; reason: string } | null

const base = (s: string) =>
  s
    .replace(/^.*[\\/]/, '')
    .replace(/\.(fcs|lmd)$/i, '')
    .trim()
    .toLowerCase()

/** Find the already-imported FCS file for a workspace sample: file name from the URI, `$FIL`, or sample name. */
export function matchSample(s: ImportedSample, docSamples: SampleDoc[], used: Set<string>): Match {
  const free = docSamples.filter((d) => !used.has(d.id))
  const tot = s.expected_total ?? (s.keywords.$TOT ? Number(s.keywords.$TOT) : null)
  const candidates: [string | null | undefined, string][] = [
    [s.uri, 'file name'],
    [s.keywords.$FIL, '$FIL'],
    [s.name, 'sample name'],
  ]
  for (const [value, reason] of candidates) {
    if (!value) continue
    const hits = free.filter(
      (d) => base(d.name) === base(value) || base(d.keywords.$FIL ?? '') === base(value),
    )
    const sized = tot ? hits.filter((d) => d.nEvents === tot) : hits
    const pick = sized[0] ?? (hits.length === 1 ? hits[0] : undefined)
    if (pick) return { docSampleId: pick.id, reason }
  }
  return null
}

export function matchAll(imp: ImportedWorkspace, docSamples: SampleDoc[]): Match[] {
  const used = new Set<string>()
  return imp.samples.map((s) => {
    const m = matchSample(s, docSamples, used)
    if (m) used.add(m.docSampleId)
    return m
  })
}

export interface VerifyRow {
  sampleName: string
  population: string
  flowjo: number | null
  flowstate: number
  diff: number | null
  pct: number | null
  status: 'exact' | 'within' | 'fail' | 'unknown'
}

/** Pass when the counts are identical, or within 0.01% of FlowJo's count. */
export function compareCounts(
  flowjo: number | null,
  flowstate: number,
): Pick<VerifyRow, 'diff' | 'pct' | 'status'> {
  if (flowjo === null) return { diff: null, pct: null, status: 'unknown' }
  const diff = flowstate - flowjo
  const pct = flowjo === 0 ? (diff === 0 ? 0 : 100) : (diff / flowjo) * 100
  if (diff === 0) return { diff, pct, status: 'exact' }
  return { diff, pct, status: Math.abs(pct) <= 0.01 ? 'within' : 'fail' }
}

export function verificationCsv(rows: VerifyRow[]): string {
  const esc = (v: string | number | null) => {
    const s = v === null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const head = [
    'Sample',
    'Population',
    'FlowJo count',
    'FlowState count',
    'Difference',
    'Percent difference',
    'Status',
  ]
  const lines = rows.map((r) =>
    [
      r.sampleName,
      r.population,
      r.flowjo,
      r.flowstate,
      r.diff,
      r.pct === null ? null : r.pct.toFixed(4),
      r.status,
    ]
      .map(esc)
      .join(','),
  )
  return `﻿${[head.join(','), ...lines].join('\n')}\n`
}

export type { Gate }
