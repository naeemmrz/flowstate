import { plainCell } from '../export/svgText'
import { quadSplit } from '@flowstate/plot-engine'
import type { Gate, Shape, TransformSpec } from '@flowstate/schemas'
import {
  type Command,
  type CompDoc,
  DEFAULT_GROUP_ID,
  descendants,
  type GateDoc,
  newId,
  populationPath,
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
  /** `gateId` is null for a population that was not imported; `skipped` says why. */
  populations: { gateId: string | null; path: string; expected: number | null; skipped?: string }[]
}

/** What to do with imported gates whose name and parent already exist in the target group. */
export type DuplicateMode = 'replace' | 'keep' | 'skip'

export interface ImportPlan {
  commands: Command[]
  verify: VerifyTarget[]
  /** Things that could not be represented; shown to the user, never dropped silently. */
  notes: string[]
  /** Things done differently from FlowJo with nothing lost (a sample in several FlowJo groups). */
  info: string[]
  /** Populations that already existed in their target group (by name and parent). */
  duplicates: { groupName: string; path: string }[]
  /** What the plan creates, for the summary screen. */
  created: {
    groups: string[]
    gates: { groupName: string; path: string; kind: string; params: string[] }[]
    transforms: { sampleId: string; param: string; spec: TransformSpec }[]
    /** Scales written as the workspace default (every sample reading the parameter shares it). */
    defaults: { param: string; spec: TransformSpec }[]
    compensations: string[]
  }
}

export interface PlanOptions {
  duplicates?: DuplicateMode
}

/** Parameters a mapped sample lacks, and the imported gates that therefore cannot be evaluated on it. */
export interface PairCheck {
  docSampleId: string
  /** Every missing parameter (gate dimensions and compensation detectors), sorted. */
  missing: string[]
  /** Compensation detectors the sample lacks (the matrix cannot be applied). */
  compMissing: string[]
  /** Imported gate id -> the missing parameters that stop it from being evaluated. */
  blocked: Map<string, string[]>
}

const stable = (v: unknown): string => JSON.stringify(v)

/** Corner of a quadrant rect (open ends: UL, UR, LR, LL), or -1. */
function quadCorner(s: Shape): number {
  if (s.kind !== 'rect' || !quadSplit(s)) return -1
  const left = s.x[0] === null
  const below = s.y[0] === null
  return left ? (below ? 3 : 0) : below ? 2 : 1
}

/**
 * FlowJo writes a quadrant gate as four rectangles. Siblings on the same axes with the same centre
 * and one rectangle per corner become one quadrant gate (shared `quadId`), as drawn with the
 * quadrant tool. Anything else (a lone quadrant, a duplicated corner) stays as it is.
 */
export function groupQuadrants(gates: GateDoc[], makeId: () => string = newId): void {
  const sets = new Map<string, GateDoc[]>()
  for (const g of gates) {
    const split = quadSplit(g.shape)
    if (!split || g.quadId || g.dims.length !== 2) continue
    const key = stable([g.parent, g.dims, split.x, split.y])
    sets.set(key, [...(sets.get(key) ?? []), g])
  }
  for (const set of sets.values()) {
    const corners = new Set(set.map((g) => quadCorner(g.shape)))
    if (set.length !== 4 || corners.size !== 4) continue
    const quadId = makeId()
    for (const g of set) g.quadId = quadId
  }
}
const uniq = (xs: Iterable<string>) => [...new Set(xs)].sort()

/** FlowJo's catch-all group; every sample is in it, so it never decides where a sample goes. */
const isAll = (name: string) => /^all samples$/i.test(name.trim())

/**
 * The FlowJo group a sample goes to. FlowState keeps one group per sample, so of the groups it is
 * in (besides All Samples) the one owning most of its gates wins; else the first one.
 */
export function groupNameOf(s: ImportedSample): string | null {
  const mine = s.groups.filter((g) => !isAll(g))
  const owned = new Map<string, number>()
  for (const g of s.gates)
    if (g.owning_group && mine.includes(g.owning_group))
      owned.set(g.owning_group, (owned.get(g.owning_group) ?? 0) + 1)
  const best = [...owned].sort((a, b) => b[1] - a[1])[0]
  return best?.[0] ?? mine[0] ?? null
}

/** FlowJo groups of a sample that it will not be in after the import (it can be in one group). */
export function droppedGroups(s: ImportedSample): string[] {
  const kept = groupNameOf(s)
  return s.groups.filter((g) => g !== kept && !(kept === null && isAll(g)))
}

/** Tag that keeps every FlowJo group a sample was in. */
export const FLOWJO_GROUPS_TAG = 'FlowJo groups'

const kw = (k: Record<string, string>, key: string) => {
  const hit = Object.keys(k).find((x) => x.toUpperCase() === key)
  return hit === undefined ? undefined : k[hit]?.trim()
}

/**
 * Signs that a mapped FCS file is not the file the workspace sample was analysed on: a different
 * event count ($TOT), file name ($FIL), acquisition date ($DATE) or start time ($BTIM).
 */
export function identityMismatch(p: Pair, sample: SampleDoc | undefined): string[] {
  if (!sample) return []
  const out: string[] = []
  const wsTot = p.imported.expected_total ?? Number(kw(p.imported.keywords, '$TOT') ?? Number.NaN)
  const fcsTot = Number(kw(sample.keywords, '$TOT') ?? sample.nEvents)
  if (Number.isFinite(wsTot) && Number.isFinite(fcsTot) && wsTot !== fcsTot)
    out.push(
      `${fcsTot.toLocaleString()} event${fcsTot === 1 ? '' : 's'} in the FCS file, ${wsTot.toLocaleString()} in the workspace`,
    )
  const norm = (k: string, v: string) => (k === '$FIL' ? base(v) : v.toUpperCase())
  for (const k of ['$FIL', '$DATE', '$BTIM']) {
    const a = kw(sample.keywords, k)
    const b = kw(p.imported.keywords, k)
    if (a && b && norm(k, a) !== norm(k, b)) out.push(`${k} ${a} here, ${b} in the workspace`)
  }
  return out
}

/** A FlowJo count: 0 is a real count; absent or negative (FlowJo's -1) means unknown. */
export function flowjoCount(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}

/**
 * Check an imported sample against the document sample it is mapped to, before anything is dispatched.
 * A gate is blocked when one of its dimensions is not a parameter of the sample, when it gates a
 * compensated detector but the matrix needs a detector the sample lacks, or when its parent or a
 * boolean operand is blocked.
 */
export function checkPair(p: Pair, sample: SampleDoc | undefined): PairCheck {
  const have = new Set((sample?.params ?? []).map((q) => q.name))
  const comp = p.imported.compensation
  const compMissing = comp ? uniq(comp.detectors.filter((d) => !have.has(d))) : []
  const compDet = new Set(compMissing.length > 0 && comp ? comp.detectors : [])
  const blocked = new Map<string, string[]>()
  const gates = p.imported.gates
  for (const g of gates) {
    const own = g.gate.dims.map((d) => d.param).filter((x) => !have.has(x))
    if (g.gate.dims.some((d) => compDet.has(d.param))) own.push(...compMissing)
    if (own.length > 0) blocked.set(g.gate.id, uniq(own))
  }
  // parents and boolean operands may come later in the list: propagate to a fixed point
  for (let changed = true; changed; ) {
    changed = false
    for (const g of gates) {
      const deps = [
        ...(g.gate.parent ? [g.gate.parent] : []),
        ...(g.gate.shape.kind === 'boolean' ? g.gate.shape.operands : []),
      ]
      const why = deps.flatMap((d) => blocked.get(d) ?? [])
      if (why.length === 0) continue
      const prev = blocked.get(g.gate.id) ?? []
      const next = uniq([...prev, ...why])
      if (next.length !== prev.length) {
        blocked.set(g.gate.id, next)
        changed = true
      }
    }
  }
  const missing = uniq([...[...blocked.values()].flat(), ...compMissing])
  return { docSampleId: p.docSampleId, missing, compMissing, blocked }
}

/** "missing parameters: FL4-H, FL5-H (3 gates affected)" */
export function describeCheck(c: PairCheck): string | null {
  if (c.missing.length === 0) return null
  const n = c.blocked.size
  const what = `missing parameter${c.missing.length === 1 ? '' : 's'}: ${c.missing.join(', ')}`
  const parts = [n > 0 ? `${n} gate${n === 1 ? '' : 's'} affected` : null]
  if (c.compMissing.length > 0) parts.push('compensation cannot be applied')
  return `${what} (${parts.filter(Boolean).join('; ')})`
}

/** `shape` with its x and y coordinates multiplied by `sx` and `sy` (scale space of linear axes). */
function scaleShape(shape: Shape, sx: number, sy: number): Shape {
  const m = (v: number | null, f: number) => (v === null ? null : v * f)
  switch (shape.kind) {
    case 'rect':
      return {
        ...shape,
        x: [m(shape.x[0], sx), m(shape.x[1], sx)],
        y: [m(shape.y[0], sy), m(shape.y[1], sy)],
      }
    case 'range':
      return { ...shape, x: [m(shape.x[0], sx), m(shape.x[1], sx)] }
    case 'polygon':
      return { ...shape, points: shape.points.map(([x, y]) => [x * sx, y * sy]) }
    case 'ellipse': {
      // S·R·diag(a², b²)·Rᵀ·S, then its eigen-decomposition: still an ellipse
      const c = Math.cos(shape.angle)
      const s = Math.sin(shape.angle)
      const [a2, b2] = [shape.a ** 2, shape.b ** 2]
      const p = (a2 * c * c + b2 * s * s) * sx * sx
      const r = (a2 * s * s + b2 * c * c) * sy * sy
      const q = (a2 - b2) * c * s * sx * sy
      const mid = (p + r) / 2
      const d = Math.hypot((p - r) / 2, q)
      return {
        ...shape,
        cx: shape.cx * sx,
        cy: shape.cy * sy,
        a: Math.sqrt(mid + d),
        b: Math.sqrt(Math.max(mid - d, 0)),
        angle: 0.5 * Math.atan2(2 * q, p - r),
      }
    }
    default:
      return shape
  }
}

/**
 * Gating-ML from other programs (FlowKit, FlowJo) gives linear Time in seconds; the engine keeps
 * raw ticks. Returns the pair with its Time coordinates divided by the sample's `$TIMESTEP`, and
 * that time step (null when nothing changed: no `$TIMESTEP`, or no gate on linear Time).
 */
export function timeToTicks(p: Pair, sample: SampleDoc | undefined): [Pair, number | null] {
  const step = Number(kw(sample?.keywords ?? {}, '$TIMESTEP'))
  if (!sample || !Number.isFinite(step) || step <= 0) return [p, null]
  const isTime = (param: string) =>
    /^time$/i.test(param) || sample.params.some((q) => q.name === param && q.kind === 'time')
  const factor = (d: Gate['dims'][number] | undefined) =>
    d && d.transform.type === 'linear' && isTime(d.param) ? 1 / step : 1
  let changed = false
  const gates = p.imported.gates.map((g) => {
    const [sx, sy] = [factor(g.gate.dims[0]), factor(g.gate.dims[1])]
    if (sx === 1 && sy === 1) return g
    changed = true
    return { ...g, gate: { ...g.gate, shape: scaleShape(g.gate.shape, sx, sy) } }
  })
  return changed ? [{ ...p, imported: { ...p.imported, gates } }, step] : [p, null]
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
 * Gate ids are remapped to fresh ids everywhere (parents, boolean operands). FlowJo samples go to the
 * group of the same name; Gating-ML templates and ungrouped samples stay in their current group.
 * Gates a sample cannot evaluate (missing parameters, see `checkPair`) are left out of its group.
 */
export function planImport(
  imp: ImportedWorkspace,
  given: Pair[],
  doc: WorkspaceDoc,
  makeId: () => string = newId,
  opts: PlanOptions = {},
): ImportPlan {
  const mode = opts.duplicates ?? 'keep'
  const commands: Command[] = []
  const notes: string[] = []
  const info: string[] = []
  const verify: VerifyTarget[] = []
  const duplicates: ImportPlan['duplicates'] = []
  const created: ImportPlan['created'] = {
    groups: [],
    gates: [],
    transforms: [],
    defaults: [],
    compensations: [],
  }
  const template = imp.format === 'gating-ml'
  // Time in seconds (other writers' Gating-ML) becomes each sample's raw ticks
  const steps = new Set<number>()
  const pairs =
    template && !imp.time_in_ticks
      ? given.map((p) => {
          const [q, step] = timeToTicks(p, doc.samples[p.docSampleId])
          if (step !== null) steps.add(step)
          return q
        })
      : given
  for (const step of steps)
    info.push(`Gates on Time were converted from seconds to raw ticks using $TIMESTEP (${step}).`)
  const checks = new Map(pairs.map((p) => [p, checkPair(p, doc.samples[p.docSampleId])]))
  const sampleName = (p: Pair) => doc.samples[p.docSampleId]?.name ?? p.imported.name

  // 1. groups
  const groupKey = (p: Pair) => (template ? null : groupNameOf(p.imported))
  const groupIds = new Map<string, string>()
  const groupNames = new Map<string, string>(Object.values(doc.groups).map((g) => [g.id, g.name]))
  const existingByName = new Map(Object.values(doc.groups).map((g) => [g.name, g.id]))
  for (const p of pairs) {
    const name = groupKey(p)
    if (!name || groupIds.has(name)) continue
    const existing = existingByName.get(name)
    if (existing && existing !== DEFAULT_GROUP_ID) {
      groupIds.set(name, existing)
    } else {
      const id = makeId()
      groupIds.set(name, id)
      groupNames.set(id, name)
      commands.push({ type: 'addGroup', id, name })
      created.groups.push(name)
    }
  }
  const targetGroup = (p: Pair): string => {
    const n = groupKey(p)
    return (n && groupIds.get(n)) || doc.samples[p.docSampleId]?.groupId || DEFAULT_GROUP_ID
  }

  // 2. move samples into their groups
  const byGroup = new Map<string, Pair[]>()
  for (const p of pairs) {
    const gid = targetGroup(p)
    byGroup.set(gid, [...(byGroup.get(gid) ?? []), p])
  }
  for (const p of pairs) {
    if (template) continue
    const lost = droppedGroups(p.imported)
    if (lost.length === 0) continue
    const kept = groupNames.get(targetGroup(p)) ?? ''
    commands.push({
      type: 'setSampleTag',
      id: p.docSampleId,
      key: FLOWJO_GROUPS_TAG,
      value: p.imported.groups.join(', '),
    })
    info.push(
      `Sample "${sampleName(p)}" is in FlowJo groups ${p.imported.groups.join(', ')}. A sample is in one group in FlowState: it is in "${kept}"; ${lost.join(', ')} ${lost.length === 1 ? 'is' : 'are'} kept as the tag "${FLOWJO_GROUPS_TAG}".`,
    )
  }
  for (const [gid, members] of byGroup) {
    const moving = members.filter((m) => doc.samples[m.docSampleId]?.groupId !== gid)
    if (moving.length > 0)
      commands.push({
        type: 'moveSamples',
        sampleIds: moving.map((m) => m.docSampleId),
        groupId: gid,
      })
  }

  // 3. gates per group, aligned by population path
  for (const [gid, members] of byGroup) {
    const base = members[0]
    if (!base) continue
    const groupName = groupNames.get(gid) ?? gid
    const existing = doc.groups[gid]

    // populations some member cannot evaluate are left out of the whole group
    const blockedPaths = new Map<string, string>()
    for (const m of members) {
      const c = checks.get(m)
      if (!c || c.blocked.size === 0) continue
      const lost: string[] = []
      for (const g of m.imported.gates) {
        const why = c.blocked.get(g.gate.id)
        if (!why) continue
        lost.push(g.path)
        if (!blockedPaths.has(g.path)) blockedPaths.set(g.path, `missing ${why.join(', ')}`)
      }
      notes.push(
        `Sample "${sampleName(m)}" has no ${c.missing.join(', ')}: ${lost.length} gate${lost.length === 1 ? '' : 's'} not imported into "${groupName}" (${lost.join(', ')}).`,
      )
    }

    const existingPaths = new Map<string, string>()
    if (existing)
      for (const id of existing.gateOrder)
        if (existing.gates[id]) existingPaths.set(populationPath(existing.gates, id), id)

    const pathToNew = new Map<string, string>()
    const baseOldToNew = new Map<string, string>()
    for (const g of base.imported.gates) {
      if (blockedPaths.has(g.path)) continue
      const id = makeId()
      pathToNew.set(g.path, id)
      baseOldToNew.set(g.gate.id, id)
    }
    /** new id -> id of the existing gate it was merged into ("skip" duplicates) */
    const alias = new Map<string, string>()
    const resolve = (id: string) => alias.get(id) ?? id
    const docPath = new Map<string, string>()
    const removed = new Set<string>()
    const usedPaths = new Set(existingPaths.keys())
    const gates: GateDoc[] = []
    for (const g of base.imported.gates) {
      const id = pathToNew.get(g.path)
      if (!id) continue
      const shape = remapShape(g.gate.shape, (o) => {
        const n = baseOldToNew.get(o)
        return n && resolve(n)
      })
      if (!shape) {
        notes.push(
          `Gate "${g.path}" refers to a population that could not be resolved and was skipped.`,
        )
        pathToNew.delete(g.path)
        continue
      }
      const newParent = g.gate.parent ? baseOldToNew.get(g.gate.parent) : undefined
      if (g.gate.parent && (!newParent || !pathToNew.has(pathOf(base.imported, g.gate.parent)))) {
        notes.push(`Gate "${g.path}" has an unresolved parent and was skipped.`)
        pathToNew.delete(g.path)
        continue
      }
      const parent = newParent ? resolve(newParent) : null
      const parentPath = newParent ? (docPath.get(newParent) ?? '') : ''
      let name = g.gate.name
      let path = `${parentPath}/${name}`
      const clash = existingPaths.get(path)
      if (clash && !removed.has(clash)) {
        duplicates.push({ groupName, path })
        if (mode === 'skip') {
          alias.set(id, clash)
          docPath.set(id, path)
          continue
        }
        if (mode === 'replace') {
          if (existing) {
            commands.push({ type: 'removeGate', groupId: gid, gateId: clash })
            removed.add(clash)
            for (const d of descendants(existing.gates, clash)) removed.add(d)
          }
        } else {
          for (let k = 2; usedPaths.has(path); k++) {
            name = `${g.gate.name} (${k})`
            path = `${parentPath}/${name}`
          }
        }
      }
      usedPaths.add(path)
      docPath.set(id, path)
      gates.push({ id, name, parent, dims: g.gate.dims, shape })
      created.gates.push({
        groupName,
        path: path.slice(1),
        kind: shape.kind === 'boolean' ? `${shape.op} gate` : `${shape.kind} gate`,
        params: g.gate.dims.map((d) => d.param),
      })
    }
    groupQuadrants(gates, makeId)
    if (gates.length > 0) commands.push({ type: 'addGates', groupId: gid, gates })
    const kept = new Set(gates.map((g) => g.id))

    // other samples: tailor where geometry differs
    for (const m of members.slice(1)) {
      const oldToNew = new Map<string, string>()
      for (const g of m.imported.gates) {
        const id = pathToNew.get(g.path)
        if (id) oldToNew.set(g.gate.id, resolve(id))
        else if (!blockedPaths.has(g.path))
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

    // plot views: show each population's first child with that child's axes (never replace a view)
    const seenParents = new Set<string>()
    for (const g of gates) {
      const key = g.parent ?? 'root'
      if (seenParents.has(key) || g.dims.length === 0) continue
      seenParents.add(key)
      if (existing?.views[key] && !removed.has(key)) continue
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
      const populations: VerifyTarget['populations'] = []
      for (const g of m.imported.gates) {
        const expected = flowjoCount(m.imported.counts[g.gate.id] ?? g.expected_count)
        const skipped = blockedPaths.get(g.path)
        if (skipped) {
          populations.push({ gateId: null, path: g.path, expected, skipped })
          continue
        }
        const id = pathToNew.get(g.path)
        if (id && (kept.has(id) || alias.has(id)))
          populations.push({ gateId: resolve(id), path: g.path, expected })
      }
      verify.push({
        docSampleId: m.docSampleId,
        sampleName: template ? sampleName(m) : m.imported.name,
        expectedTotal: flowjoCount(m.imported.expected_total),
        populations,
      })
    }
  }

  // 4. compensation (identical matrices are shared, also with matrices already in the document)
  const compByKey = new Map<string, string>(
    Object.values(doc.compensations).map((c) => [stable([c.spec.detectors, c.spec.values]), c.id]),
  )
  for (const p of pairs) {
    const c = p.imported.compensation
    const check = checks.get(p)
    if (c && c.detectors.length > 0) {
      if (check && check.compMissing.length > 0) {
        notes.push(
          `Compensation "${c.name || p.imported.name}" was not applied to "${sampleName(p)}": the sample has no ${check.compMissing.join(', ')}.`,
        )
      } else {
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
          created.compensations.push(comp.name)
        }
        commands.push({
          type: 'assignCompensation',
          sampleIds: [p.docSampleId],
          compensationId: id,
        })
      }
    }
  }
  const defaults = template ? new Map<string, TransformSpec>() : sharedScales(pairs, doc)
  for (const [param, spec] of defaults) {
    commands.push({ type: 'setTransformDefault', param, spec })
    created.defaults.push({ param, spec })
  }
  for (const p of pairs) {
    const own = doc.samples[p.docSampleId]
    const have = new Set((own?.params ?? []).map((q) => q.name))
    for (const [param, spec] of Object.entries(p.imported.transforms)) {
      if (!have.has(param)) continue
      const def = defaults.get(param)
      if (def && stable(def) === stable(spec)) {
        // the default now carries FlowJo's scale: an older override of this sample would hide it
        if (own?.transforms[param])
          commands.push({ type: 'setSampleTransform', sampleId: p.docSampleId, param, spec: null })
        continue
      }
      commands.push({ type: 'setSampleTransform', sampleId: p.docSampleId, param, spec })
      created.transforms.push({ sampleId: p.docSampleId, param, spec })
    }
  }
  return { commands, verify, notes, info, duplicates, created }
}

/**
 * FlowJo scales that become the workspace default: the scale most imported samples use for a
 * parameter, when every sample of the document reading that parameter is either imported with a
 * scale for it or keeps its own (so files added later get FlowJo's scale, and no other sample's
 * plots change). Samples whose scale differs keep a per-sample one.
 */
export function sharedScales(pairs: Pair[], doc: WorkspaceDoc): Map<string, TransformSpec> {
  const specs = new Map<string, Map<string, TransformSpec>>()
  for (const p of pairs) {
    const have = new Set((doc.samples[p.docSampleId]?.params ?? []).map((q) => q.name))
    for (const [param, spec] of Object.entries(p.imported.transforms)) {
      if (!have.has(param)) continue
      const m = specs.get(param) ?? new Map<string, TransformSpec>()
      m.set(p.docSampleId, spec)
      specs.set(param, m)
    }
  }
  const out = new Map<string, TransformSpec>()
  for (const [param, bySample] of specs) {
    const covered = doc.sampleOrder.every((id) => {
      const s = doc.samples[id]
      return !s?.params.some((q) => q.name === param) || bySample.has(id) || !!s.transforms[param]
    })
    if (!covered) continue
    const votes = new Map<string, { spec: TransformSpec; n: number }>()
    for (const spec of bySample.values()) {
      const k = stable(spec)
      votes.set(k, { spec, n: (votes.get(k)?.n ?? 0) + 1 })
    }
    const best = [...votes.values()].sort((a, b) => b.n - a.n)[0]
    if (best) out.set(param, best.spec)
  }
  return out
}

function pathOf(s: ImportedSample, gateId: string): string {
  return s.gates.find((g) => g.gate.id === gateId)?.path ?? ''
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
  /** null when the population was not evaluated (see `note`) */
  flowstate: number | null
  diff: number | null
  pct: number | null
  status: 'exact' | 'within' | 'fail' | 'unknown' | 'skipped'
  note?: string
}

/** Exact when identical; 'within' a nonzero difference of at most 0.01% (still a difference). */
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
    const s = v === null ? '' : plainCell(String(v))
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
      // the words of the on-screen badges
      r.status === 'skipped'
        ? `not evaluated (${r.note ?? 'skipped'})`
        : r.status === 'within'
          ? 'differs slightly'
          : r.status === 'fail'
            ? 'differs'
            : r.status === 'unknown'
              ? 'no FlowJo count'
              : r.status,
    ]
      .map(esc)
      .join(','),
  )
  return `﻿${[head.join(','), ...lines].join('\n')}\n`
}

export type { Gate }

const rank = (s: VerifyRow['status']) =>
  ({ fail: 0, skipped: 1, within: 2, unknown: 3, exact: 4 })[s]

/**
 * Verification rows by sample, each sample's populations in hierarchy order as FlowJo lists them;
 * or by result (differences first), then sample.
 */
export function sortRows(rows: VerifyRow[], byResult: boolean): VerifyRow[] {
  const bySample = (a: VerifyRow, b: VerifyRow) =>
    a.sampleName.localeCompare(b.sampleName, undefined, { numeric: true })
  // Array.prototype.sort is stable: rows of one sample keep the order they were evaluated in
  return [...rows].sort(
    byResult ? (a, b) => rank(a.status) - rank(b.status) || bySample(a, b) : bySample,
  )
}
