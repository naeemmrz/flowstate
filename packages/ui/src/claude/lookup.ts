import type { Dim, ParamInfo } from '@flowstate/schemas'
import {
  DEFAULT_GROUP_ID,
  type GroupDoc,
  markerMatch,
  populationPath,
  type SampleDoc,
  sourceOfChannel,
  transformFor,
  type WorkspaceDoc,
} from '@flowstate/state'
import { paramLabel } from '../views/gating/lib'

/** Finding what a tool call names. Every failure says what there is instead. */

const some = (names: readonly string[], n = 30): string =>
  names.length > n
    ? `${names.slice(0, n).join(', ')} and ${names.length - n} more`
    : names.join(', ')

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The one item whose id or name is `ref`: exactly, else ignoring case. */
function one<T extends { id: string; name: string }>(what: string, all: T[], ref: string): T {
  const byId = all.find((x) => x.id === ref)
  if (byId) return byId
  for (const eq of [(a: string) => a === ref, (a: string) => same(a, ref)]) {
    const hits = all.filter((x) => eq(x.name))
    if (hits.length === 1) return hits[0] as T
    if (hits.length > 1)
      throw new Error(
        `Several ${what}s are called ${ref}; use the id: ${hits.map((h) => h.id).join(', ')}`,
      )
  }
  throw new Error(
    all.length === 0
      ? `The project has no ${what}s yet`
      : `No ${what} is called ${ref}. There are: ${some(all.map((x) => x.name))}`,
  )
}

const present = <T>(ids: readonly string[], by: Record<string, T>): T[] =>
  ids.flatMap((id) => (by[id] ? [by[id] as T] : []))

export const allSamples = (doc: WorkspaceDoc) => present(doc.sampleOrder, doc.samples)
export const allGroups = (doc: WorkspaceDoc) => present(doc.groupOrder, doc.groups)
export const allTables = (doc: WorkspaceDoc) => present(doc.tableOrder, doc.tables)
export const allCharts = (doc: WorkspaceDoc) => present(doc.chartOrder ?? [], doc.charts ?? {})
export const allLayouts = (doc: WorkspaceDoc) => present(doc.layoutOrder, doc.layouts)

export const findSample = (doc: WorkspaceDoc, ref: string): SampleDoc =>
  one('sample', allSamples(doc), ref)
export const findTable = (doc: WorkspaceDoc, ref: string) => one('table', allTables(doc), ref)
export const findChart = (doc: WorkspaceDoc, ref: string) => one('chart', allCharts(doc), ref)
export const findLayout = (doc: WorkspaceDoc, ref: string) => one('layout', allLayouts(doc), ref)
export const samplesOf = (doc: WorkspaceDoc, groupId: string): SampleDoc[] =>
  allSamples(doc).filter((s) => s.groupId === groupId)

/** The group called `ref`, or (none given) the sample's, or the only one with samples. */
export function findGroup(doc: WorkspaceDoc, ref?: string, sample?: SampleDoc): GroupDoc {
  if (ref) {
    // the first group is shown as "All samples"
    if (same(ref, 'all samples') && doc.groups[DEFAULT_GROUP_ID])
      return doc.groups[DEFAULT_GROUP_ID]
    return one('group', allGroups(doc), ref)
  }
  const own = sample && doc.groups[sample.groupId]
  if (own) return own
  const used = allGroups(doc).filter((g) => samplesOf(doc, g.id).length > 0)
  if (used.length === 1) return used[0] as GroupDoc
  throw new Error(
    used.length === 0
      ? 'The project has no samples yet'
      : `Several groups have samples; set \`group\` to one of: ${used.map((g) => g.name).join(', ')}`,
  )
}

/** The samples a call is about: those named, else every sample of the group. */
export function pickSamples(doc: WorkspaceDoc, refs?: string[], group?: string): SampleDoc[] {
  if (refs?.length) return [...new Set(refs.map((r) => findSample(doc, r)))]
  const g = findGroup(doc, group)
  const list = samplesOf(doc, g.id)
  if (list.length === 0) throw new Error(`Group ${g.name} has no samples`)
  return list
}

/** Gate id of a population: its path, its id, or its name when only one has it; null for all events. */
export function findPopulation(group: GroupDoc, ref?: string | null): string | null {
  const want = ref?.trim()
  if (!want || want === '/') return null
  if (group.gates[want]) return want
  const ids = Object.keys(group.gates)
  const paths = new Map(ids.map((id) => [id, populationPath(group.gates, id)]))
  const path = want.startsWith('/') ? want : `/${want}`
  for (const eq of [(p: string) => p === path, (p: string) => same(p, path)]) {
    const hits = ids.filter((id) => eq(paths.get(id) as string))
    if (hits.length === 1) return hits[0] as string
  }
  const named = ids.filter((id) => same(group.gates[id]?.name ?? '', want))
  if (named.length === 1) return named[0] as string
  if (named.length > 1)
    throw new Error(
      `Several populations are called ${want}; use the path: ${named.map((id) => paths.get(id)).join(', ')}`,
    )
  throw new Error(
    ids.length === 0
      ? `Group ${group.name} has no populations yet, only / (all events)`
      : `Group ${group.name} has no population ${want}. There are: ${some([...paths.values()], 60)}`,
  )
}

/** A gate (not all events). */
export function findGate(group: GroupDoc, ref: string): string {
  const id = findPopulation(group, ref)
  if (id === null) throw new Error('"/" is all events, not a gate')
  return id
}

/** The parameter of a sample called `ref`: channel or marker, with the area where there is a choice. */
export function findParam(sample: SampleDoc, ref: string): ParamInfo {
  const ps = sample.params
  const exact = ps.find((p) => p.name === ref) ?? ps.find((p) => same(p.name, ref))
  if (exact) return exact
  const mapped = sample.paramMap?.[ref]
  const via = mapped && ps.find((p) => p.name === mapped)
  if (via) return via
  const hits = ps.filter((p) => p.stain && same(p.stain.trim(), ref.trim()))
  const area = hits.filter((p) => /-A$/i.test(p.name))
  const pick = hits.length === 1 ? hits[0] : area.length === 1 ? area[0] : undefined
  if (pick) return pick
  if (hits.length > 1)
    throw new Error(
      `Several channels of ${sample.name} measure ${ref}; use one of: ${hits.map((p) => p.name).join(', ')}`,
    )
  const loose = markerMatch(sample, ref)
  if (loose) return loose
  throw new Error(
    `${sample.name} has no parameter ${ref}. It has: ${some(
      ps.map((p) => paramLabel(p)),
      80,
    )}`,
  )
}

/** A parameter with its scale, under the name the group's gates use for it. */
export function dimOf(doc: WorkspaceDoc, sample: SampleDoc, p: ParamInfo): Dim {
  return {
    param: sourceOfChannel(sample, p.name) ?? p.name,
    transform: transformFor(doc, sample.id, p.name),
  }
}
