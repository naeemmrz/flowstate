import { descendants, type GateDoc, useWorkspace, type WorkspaceDoc } from '@flowstate/state'
import { formatShortcut } from '../../commands/registry'
import { askConfirm } from '../../design-system/confirm'
import { confirmDelete } from '../../shell/settings'

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/**
 * What uses the gates `ids`: "CD4+ is used by 1 table, 1 chart and 2 layout items; they will show
 * it as missing." Empty when nothing does.
 */
export function gateUsesText(
  doc: Pick<WorkspaceDoc, 'tables' | 'charts' | 'layouts'>,
  ids: ReadonlySet<string>,
  name: string,
): string {
  const tables = Object.values(doc.tables ?? {}).filter((t) =>
    t.columns.some((c) => c.population !== null && ids.has(c.population)),
  )
  const cols = new Set(
    tables.flatMap((t) =>
      t.columns.filter((c) => c.population !== null && ids.has(c.population)).map((c) => c.id),
    ),
  )
  const charts = Object.values(doc.charts ?? {}).filter((c) =>
    c.columnIds.some((id) => cols.has(id)),
  )
  const pops = (it: Record<string, unknown>): unknown[] => [
    it.population,
    ...((it.populations as unknown[] | undefined) ?? []),
    ...((it.series as { population?: unknown }[] | undefined) ?? []).map((s) => s.population),
  ]
  let items = 0
  for (const l of Object.values(doc.layouts ?? {}))
    for (const pg of l.pages)
      for (const it of pg.items)
        if (
          pops(it as unknown as Record<string, unknown>).some(
            (p) => typeof p === 'string' && ids.has(p),
          )
        )
          items++
  const parts = [
    tables.length ? count(tables.length, 'table') : '',
    charts.length ? count(charts.length, 'chart') : '',
    items ? count(items, 'layout item') : '',
  ].filter(Boolean)
  if (parts.length === 0) return ''
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
  return `${name} is used by ${list}; they will show it as missing.`
}

const usesOf = (ids: Iterable<string>, name: string) =>
  gateUsesText(useWorkspace.getState().doc, new Set(ids), name)

/**
 * Ask before deleting a gate. A gate with child gates, or one a table, chart or layout uses,
 * always asks (with Cancel focused); an unused leaf asks only when the user turned confirmation on.
 */
export function confirmGateDelete(gates: Record<string, GateDoc>, id: string): Promise<boolean> {
  const g = gates[id]
  if (!g) return Promise.resolve(false)
  const under = descendants(gates, id)
  const n = under.length
  const uses = usesOf([id, ...under], n === 0 ? g.name : `${g.name} or a gate under it`)
  const undo = `${formatShortcut('mod+z')} brings it back (until the page is reloaded).`
  if (n === 0 && !uses) return confirmDelete(`gate "${g.name}"`)
  if (n === 0)
    return askConfirm({
      title: `Delete ${g.name}?`,
      message: `${uses} ${undo}`,
      confirmLabel: 'Delete gate',
      danger: true,
    })
  return askConfirm({
    title: `Delete ${g.name} and its ${n} child gate${n === 1 ? '' : 's'}?`,
    message: `The whole branch under ${g.name} is removed.${uses ? ` ${uses}` : ''} ${undo}`,
    confirmLabel: `Delete ${n + 1} gates`,
    danger: true,
  })
}

/** The gates of `ids` that no other gate of `ids` is an ancestor of (removing them removes the rest). */
export function topGates(gates: Record<string, GateDoc>, ids: readonly string[]): string[] {
  const set = new Set(ids)
  return ids.filter((id) => {
    const seen = new Set<string>()
    let p = gates[id]?.parent
    while (p && !seen.has(p)) {
      if (set.has(p)) return false
      seen.add(p)
      p = gates[p]?.parent
    }
    return !!gates[id]
  })
}

/** Ask before deleting several gates at once (always asks; the count includes child gates). */
export function confirmGatesDelete(
  gates: Record<string, GateDoc>,
  ids: readonly string[],
): Promise<boolean> {
  const gone = new Set(topGates(gates, ids).flatMap((id) => [id, ...descendants(gates, id)]))
  const one = gone.size === 1 ? gates[[...gone][0] as string] : undefined
  if (one)
    return usesOf([one.id], one.name) ? confirmGateDelete(gates, one.id) : Promise.resolve(true)
  if (gone.size === 0) return Promise.resolve(false)
  const uses = usesOf(gone, 'One of them')
  return askConfirm({
    title: `Delete ${gone.size} gates?`,
    message: `${ids.length} selected gate${ids.length === 1 ? '' : 's'}${gone.size > ids.length ? ' and the gates under them' : ''} are removed.${uses ? ` ${uses}` : ''} ${formatShortcut('mod+z')} brings them back (until the page is reloaded).`,
    confirmLabel: `Delete ${gone.size} gates`,
    danger: true,
  })
}
