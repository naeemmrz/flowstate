import type { Dim, ParamInfo } from '@flowstate/schemas'
import {
  type LayoutItem,
  type LayoutSheet,
  mappedParam,
  markerKey,
  markerOf,
  missingText,
  resolveFor,
  type SampleDoc,
  type WorkspaceDoc,
} from '@flowstate/state'

/**
 * Layout items store gate ids of the layout's home group. A sample of another group draws the gate
 * with the same name path in its own tree; a group without that population gets a clear note.
 */

/** Set on a fragment whose population is missing for the drawn sample (value: the reason). */
export const MISSING_ATTR = 'data-fs-missing'
/** A table-item row whose population the sample's group lacks: `MISSING_POP` + reason. */
export const MISSING_POP = '∅'

export interface ResolvedItem {
  item: LayoutItem
  /** Why parts of the item cannot be drawn for this sample (none when everything resolved). */
  missing: string[]
}

export function resolveItem(
  doc: Pick<WorkspaceDoc, 'groups' | 'samples'>,
  layout: Pick<LayoutSheet, 'groupId'>,
  it: LayoutItem,
  iter: string,
): ResolvedItem {
  const home = layout.groupId
  const missing: string[] = []
  const one = (sample: string | null, population: string | null, path?: string[]) => {
    const r = resolveFor(doc, home, population, path, sample ?? iter)
    if (r.ok) return r.id
    missing.push(missingText(r))
    return undefined
  }
  switch (it.kind) {
    case 'plot':
    case 'label': {
      const id = one(it.sample, it.population, it.path)
      return { item: id === undefined ? it : { ...it, population: id }, missing }
    }
    case 'overlay': {
      const series = it.series.flatMap((s) => {
        const id = one(s.sample, s.population, s.path)
        return id === undefined ? [] : [{ ...s, population: id }]
      })
      return { item: { ...it, series }, missing }
    }
    case 'table': {
      const populations = it.populations.map((p, i) => {
        const before = missing.length
        const id = one(it.sample, p, it.paths?.[i] ?? undefined)
        return id === undefined ? `${MISSING_POP}${missing[before] ?? ''}` : id
      })
      return { item: { ...it, populations }, missing }
    }
    default:
      return { item: it, missing }
  }
}

/** Reasons recorded in a rendered page (fragments marked with `MISSING_ATTR`), without repeats. */
export function missingIn(svg: string): string[] {
  const out = new Set<string>()
  for (const m of svg.matchAll(new RegExp(`${MISSING_ATTR}="([^"]*)"`, 'g')))
    out.add(
      (m[1] ?? '')
        .replaceAll('&quot;', '"')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&'),
    )
  return [...out]
}

/** A layout dimension on the sample's own channel (its channel map), or null when it has none. */
export function mapDim(sample: SampleDoc | undefined, d: Dim): Dim | null {
  const to = sample ? mappedParam(sample, d.param) : d.param
  return to === undefined ? null : to === d.param ? d : { ...d, param: to }
}

/**
 * The sample's channel for `param`: its own or channel-mapped one, else the one parameter whose
 * stain ($PnS, as channel mapping matches) is the parameter's marker. Undefined when there is none
 * or the stain is on several channels.
 */
export function stainParam(
  doc: Pick<WorkspaceDoc, 'samples'> & Partial<Pick<WorkspaceDoc, 'sampleOrder'>>,
  sample: SampleDoc,
  param: string,
): string | undefined {
  const own = mappedParam(sample, param)
  if (own !== undefined) return own
  const marker = (doc.sampleOrder ? markerOf(doc as WorkspaceDoc, param) : '') || param
  const key = markerKey({ name: marker, stain: marker } as ParamInfo)
  if (!key) return undefined
  const hits = sample.params.filter((p) => markerKey(p) === key)
  return hits.length === 1 ? hits[0]?.name : undefined
}

/** `mapDim` that also matches by stain name (overlays across cytometers). */
export function stainDim(
  doc: Pick<WorkspaceDoc, 'samples'> & Partial<Pick<WorkspaceDoc, 'sampleOrder'>>,
  sample: SampleDoc | undefined,
  d: Dim,
): Dim | null {
  if (!sample) return d
  const to = stainParam(doc, sample, d.param)
  return to === undefined ? null : to === d.param ? d : { ...d, param: to }
}

/** Parameters an item reads directly (its axes, or a table's statistic parameter). */
export function itemParams(it: LayoutItem): string[] {
  switch (it.kind) {
    case 'plot':
      return it.y_dim ? [it.x_dim.param, it.y_dim.param] : [it.x_dim.param]
    case 'overlay':
      return [it.x_dim.param]
    case 'table':
      return it.param ? [it.param] : []
    default:
      return []
  }
}

/**
 * The doc with each listed sample's channel map extended by stain name: a parameter of its group's
 * gates, or one of `params`, that the sample lacks reads the one channel stained with it (as
 * overlays do), so a plot, its gates and a table on that sample agree with an overlay of the same
 * file. `matched` names each such parameter's channel ("CD3" -> "PE-Cy7-A") for the note on the
 * item. The doc is returned unchanged when nothing matched.
 */
export function stainMaps<D extends Pick<WorkspaceDoc, 'samples' | 'groups' | 'sampleOrder'>>(
  doc: D,
  sampleIds: readonly string[],
  params: readonly string[],
): { doc: D; matched: Record<string, string> } {
  let samples = doc.samples
  const matched: Record<string, string> = {}
  for (const sid of new Set(sampleIds)) {
    const s = doc.samples[sid]
    if (!s?.params) continue
    const want = new Set(params)
    for (const g of Object.values(doc.groups[s.groupId]?.gates ?? {}))
      for (const d of g.dims) want.add(d.param)
    const taken = new Set(Object.values(s.paramMap ?? {}))
    const add: Record<string, string> = {}
    for (const p of want) {
      if (mappedParam(s, p) !== undefined) continue
      const to = stainParam(doc, s, p)
      // a channel already mapped, or itself a parameter in use, is left alone
      if (!to || taken.has(to) || want.has(to)) continue
      add[p] = to
      taken.add(to)
    }
    if (Object.keys(add).length === 0) continue
    samples = { ...samples, [sid]: { ...s, paramMap: { ...s.paramMap, ...add } } }
    Object.assign(matched, add)
  }
  return { doc: samples === doc.samples ? doc : { ...doc, samples }, matched }
}

/**
 * Items name the group's parameters; a sample of another panel reads them through its channel map.
 * Dimensions are put on its channels; a parameter it cannot read is reported (the item is drawn as
 * a note and the export lists the page as a problem).
 */
export function mapItemParams(
  doc: Pick<WorkspaceDoc, 'samples'> & Partial<Pick<WorkspaceDoc, 'sampleOrder'>>,
  it: LayoutItem,
  iter: string,
): ResolvedItem {
  const missing: string[] = []
  const lacks = (sample: SampleDoc | undefined, param: string) => {
    const t = `${sample?.name ?? 'This sample'} has no parameter '${param}'; map its channel in Gating`
    if (!missing.includes(t)) missing.push(t)
  }
  const dim = (sample: SampleDoc | undefined, d: Dim): Dim => {
    const m = mapDim(sample, d)
    if (!m) lacks(sample, d.param)
    return m ?? d
  }
  switch (it.kind) {
    case 'plot': {
      const sample = doc.samples[it.sample ?? iter]
      if (!sample) return { item: it, missing }
      const x_dim = dim(sample, it.x_dim)
      const y_dim = it.y_dim ? dim(sample, it.y_dim) : null
      return { item: { ...it, x_dim, y_dim }, missing }
    }
    case 'overlay': {
      // across cytometers a series reads the channel with the same stain ($PnS) when it is unique
      const series = it.series.filter((s) => {
        const sample = doc.samples[s.sample ?? iter]
        if (!sample || stainDim(doc, sample, it.x_dim)) return true
        const t = `${sample.name} has no parameter '${it.x_dim.param}' (left out of the overlay)`
        if (!missing.includes(t)) missing.push(t)
        return false
      })
      return { item: series.length === it.series.length ? it : { ...it, series }, missing }
    }
    case 'table': {
      const sample = doc.samples[it.sample ?? iter]
      if (!sample || !it.param) return { item: it, missing }
      const to = mappedParam(sample, it.param)
      if (to === undefined) {
        lacks(sample, it.param)
        return { item: it, missing }
      }
      return { item: to === it.param ? it : { ...it, param: to }, missing }
    }
    default:
      return { item: it, missing }
  }
}
