import type {
  GateDoc,
  GroupScope,
  LayoutDoc,
  LayoutItem,
  TableColumn,
  TableDoc,
  WorkspaceDoc,
} from './document'

/**
 * Population references across groups. Each group owns its gate tree; tables and layouts store the
 * gate id of their home group plus the gate's name path. A sample of another group resolves the
 * reference to the gate with the same path in its own group's tree.
 */

/** Gate names from the root down to `id` (empty for all events or an unknown gate). */
export function gatePath(gates: Record<string, GateDoc>, id: string | null): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (let g = id ? gates[id] : undefined; g && !seen.has(g.id); ) {
    seen.add(g.id)
    out.unshift(g.name)
    g = g.parent ? gates[g.parent] : undefined
  }
  return out
}

/** A name inside a path text: a "/" in an (older) gate name shows as "∕" so the levels stay unambiguous. */
export const pathPart = (name: string): string => name.replaceAll('/', '∕')

export const pathText = (path: readonly string[]): string => `/${path.map(pathPart).join('/')}`

/** The gate of a tree at this name path, or null. Siblings with the same name: the first in `order`. */
export function findByPath(
  gates: Record<string, GateDoc>,
  path: readonly string[],
  order?: readonly string[],
): string | null {
  if (path.length === 0) return null
  const list = order ? order.flatMap((id) => (gates[id] ? [gates[id] as GateDoc] : [])) : null
  const all = list && list.length === Object.keys(gates).length ? list : Object.values(gates)
  let parent: string | null = null
  for (const name of path) {
    const next: GateDoc | undefined = all.find((g) => g.parent === parent && g.name === name)
    if (!next) return null
    parent = next.id
  }
  return parent
}

/**
 * Current path of a reference: its gate's path in the home group, else in whichever group holds
 * the gate id, else the saved path (the gate was deleted). Null when nothing is known.
 */
export function refPath(
  doc: Pick<WorkspaceDoc, 'groups'>,
  home: string,
  id: string,
  saved?: readonly string[] | null,
): string[] | null {
  const h = doc.groups[home]
  if (h?.gates[id]) return gatePath(h.gates, id)
  for (const g of Object.values(doc.groups)) if (g.gates[id]) return gatePath(g.gates, id)
  return saved ? [...saved] : null
}

/** A reference resolved for one group: the gate id (null: all events), or what is missing where. */
export type Resolved =
  | { ok: true; id: string | null }
  | { ok: false; path: string[]; group: string; groupName: string }

/** Resolve a population reference for the samples of group `groupId`. */
export function resolveIn(
  doc: Pick<WorkspaceDoc, 'groups'>,
  home: string,
  id: string | null,
  saved: readonly string[] | null | undefined,
  groupId: string,
): Resolved {
  if (id === null) return { ok: true, id: null }
  const g = doc.groups[groupId]
  if (g?.gates[id]) return { ok: true, id }
  const path = refPath(doc, home, id, saved) ?? []
  const found = g && path.length ? findByPath(g.gates, path, g.gateOrder) : null
  return found
    ? { ok: true, id: found }
    : { ok: false, path, group: groupId, groupName: g?.name ?? groupId }
}

/** Resolve a population reference for one sample (its group's tree). */
export function resolveFor(
  doc: Pick<WorkspaceDoc, 'groups' | 'samples'>,
  home: string,
  id: string | null,
  saved: readonly string[] | null | undefined,
  sampleId: string,
): Resolved {
  return resolveIn(doc, home, id, saved, doc.samples[sampleId]?.groupId ?? '')
}

/** Placeholder text for a reference a group cannot resolve. */
export const missingText = (r: Extract<Resolved, { ok: false }>): string =>
  `No population ${r.path.length ? pathText(r.path) : '(deleted)'} in group ${r.groupName}`

/**
 * Groups covered by a scope (existing groups only, in group order); unset is the home group. 'all'
 * leaves out compensation-control groups; listing one includes it.
 */
export function scopeGroups(
  doc: Pick<WorkspaceDoc, 'groups' | 'groupOrder'>,
  home: string,
  scope: GroupScope | undefined,
): string[] {
  if (scope === 'all') return doc.groupOrder.filter((g) => doc.groups[g] && !doc.groups[g].controls)
  const ids = new Set(scope && scope.length > 0 ? scope : [home])
  return doc.groupOrder.filter((g) => ids.has(g) && doc.groups[g])
}

/** Sample ids covered by a scope, grouped in group order, each group's samples in sample order. */
export function scopeSamples(
  doc: Pick<WorkspaceDoc, 'groups' | 'groupOrder' | 'samples' | 'sampleOrder'>,
  home: string,
  scope: GroupScope | undefined,
): string[] {
  const groups = scopeGroups(doc, home, scope)
  // A home group that no longer exists still shows its (re-homed) samples as before.
  if (groups.length === 0) groups.push(home)
  return groups.flatMap((g) => doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === g))
}

const same = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) =>
  (a ?? null) === (b ?? null) ||
  (!!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]))

/** Current path of a gate that exists somewhere (null when it does not). */
function livePath(doc: Pick<WorkspaceDoc, 'groups'>, home: string, id: string): string[] | null {
  const h = doc.groups[home]
  if (h?.gates[id]) return gatePath(h.gates, id)
  for (const g of Object.values(doc.groups)) if (g.gates[id]) return gatePath(g.gates, id)
  return null
}

/** The array itself when every element is unchanged, else the new one. */
const keep = <T>(before: T[], after: T[]): T[] =>
  after.every((x, i) => x === before[i]) ? before : after

/**
 * Columns with the live path of every existing gate they refer to. Unchanged columns (and the
 * array, when nothing changed) are returned as they are; inputs are never mutated.
 */
export function columnsWithPaths(
  doc: Pick<WorkspaceDoc, 'groups'>,
  home: string,
  columns: TableColumn[],
): TableColumn[] {
  return keep(
    columns,
    columns.map((c) => {
      let out = c
      if (c.population !== null) {
        const p = livePath(doc, home, c.population)
        if (p && !same(p, c.path)) out = { ...out, path: p }
      }
      if ((c.stat === 'percent_ancestor' || c.stat === 'absolute_count') && c.ancestor) {
        const p = livePath(doc, home, c.ancestor)
        if (p && !same(p, c.ancestorPath)) out = { ...out, ancestorPath: p }
      }
      return out
    }),
  )
}

/** Same for the items of a layout page. */
export function itemsWithPaths(
  doc: Pick<WorkspaceDoc, 'groups'>,
  home: string,
  items: LayoutItem[],
): LayoutItem[] {
  const fill = <T extends { population: string | null; path?: string[] }>(o: T): T => {
    if (o.population === null) return o
    const p = livePath(doc, home, o.population)
    return p && !same(p, o.path) ? { ...o, path: p } : o
  }
  return keep(
    items,
    items.map((it): LayoutItem => {
      if (it.kind === 'plot' || it.kind === 'label') return fill(it)
      if (it.kind === 'overlay') {
        const series = keep(it.series, it.series.map(fill))
        return series === it.series ? it : { ...it, series }
      }
      if (it.kind === 'table') {
        const paths = it.populations.map((id, i) =>
          id === null ? null : (livePath(doc, home, id) ?? it.paths?.[i] ?? null),
        )
        const before = it.paths ?? []
        const changed = paths.length !== before.length || paths.some((p, i) => !same(p, before[i]))
        return changed ? { ...it, paths } : it
      }
      return it
    }),
  )
}

export function tableWithPaths(doc: Pick<WorkspaceDoc, 'groups'>, t: TableDoc): TableDoc {
  const columns = columnsWithPaths(doc, t.groupId, t.columns)
  return columns === t.columns ? t : { ...t, columns }
}

export function layoutWithPaths(doc: Pick<WorkspaceDoc, 'groups'>, l: LayoutDoc): LayoutDoc {
  const pages = keep(
    l.pages,
    l.pages.map((p) => {
      const items = itemsWithPaths(doc, l.groupId, p.items)
      return items === p.items ? p : { ...p, items }
    }),
  )
  return pages === l.pages ? l : { ...l, pages }
}

/** Refresh the stored paths of every table and layout (after a rename or move of gates). */
export function syncAllPaths(doc: WorkspaceDoc): void {
  for (const [id, t] of Object.entries(doc.tables)) {
    const next = tableWithPaths(doc, t)
    if (next !== t) doc.tables[id] = next
  }
  for (const [id, l] of Object.entries(doc.layouts)) {
    const next = layoutWithPaths(doc, l)
    if (next !== l) doc.layouts[id] = next
  }
}

/** Older documents: fill the paths of tables and layouts (the input is not changed). */
export function migratePaths(doc: WorkspaceDoc): WorkspaceDoc {
  const tables = Object.fromEntries(
    Object.entries(doc.tables ?? {}).map(([k, t]) => [k, tableWithPaths(doc, t)]),
  )
  const layouts = Object.fromEntries(
    Object.entries(doc.layouts ?? {}).map(([k, l]) => [k, layoutWithPaths(doc, l)]),
  )
  return { ...doc, tables, layouts }
}

/**
 * Columns re-bound to another home group: each population and ancestor takes the id of the gate
 * with the same path there (kept as is when the group has none, so it still resolves by path).
 * Formula references follow `ids` when the columns get new ids.
 */
export function rebindColumns(
  doc: Pick<WorkspaceDoc, 'groups'>,
  from: string,
  to: string,
  columns: TableColumn[],
  ids?: Record<string, string>,
): TableColumn[] {
  const g = doc.groups[to]
  const bind = (id: string | null, saved?: string[]) => {
    if (id === null) return { id: null, path: undefined }
    const path = refPath(doc, from, id, saved)
    const found = g && path ? findByPath(g.gates, path, g.gateOrder) : null
    return { id: found ?? id, path: path ?? saved }
  }
  return columns.map((c) => {
    const out: TableColumn = { ...c, id: ids?.[c.id] ?? c.id }
    const p = bind(c.population, c.path)
    out.population = p.id
    if (p.path) out.path = p.path
    else delete out.path
    if (c.population !== null && g?.gates[p.id ?? '']) delete out.missing
    if ((c.stat === 'percent_ancestor' || c.stat === 'absolute_count') && c.ancestor) {
      const a = bind(c.ancestor, c.ancestorPath)
      out.ancestor = a.id
      if (a.path) out.ancestorPath = a.path
    }
    if (c.refs && ids) out.refs = c.refs.map((r) => ids[r] ?? r)
    return out
  })
}

/** Why a chart a layout item points to is gone: its table was deleted, or the chart itself. */
export function missingChartText(
  doc: Pick<WorkspaceDoc, 'chartsOfDeletedTables'>,
  chartId: string,
) {
  return doc.chartsOfDeletedTables?.includes(chartId)
    ? "Chart's table was deleted"
    : 'Chart was deleted'
}
