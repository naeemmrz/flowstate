import {
  type LayoutItem,
  type LayoutSheet,
  missingText,
  resolveFor,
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
