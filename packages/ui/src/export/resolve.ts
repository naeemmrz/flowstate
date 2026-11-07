import type { Dim } from '@flowstate/schemas'
import {
  type LayoutItem,
  type LayoutSheet,
  mappedParam,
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
 * Items name the group's parameters; a sample of another panel reads them through its channel map.
 * Dimensions are put on its channels; a parameter it cannot read is reported (the item is drawn as
 * a note and the export lists the page as a problem).
 */
export function mapItemParams(
  doc: Pick<WorkspaceDoc, 'samples'>,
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
      const series = it.series.filter((s) => {
        const sample = doc.samples[s.sample ?? iter]
        if (!sample || mapDim(sample, it.x_dim)) return true
        lacks(sample, it.x_dim.param)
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
