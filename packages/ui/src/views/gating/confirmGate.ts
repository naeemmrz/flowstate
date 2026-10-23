import { descendants, type GateDoc } from '@flowstate/state'
import { formatShortcut } from '../../commands/registry'
import { askConfirm } from '../../design-system/confirm'
import { confirmDelete } from '../../shell/settings'

/**
 * Ask before deleting a gate. A gate with child gates always asks (the whole branch goes), with
 * Cancel focused; a leaf asks only when the user turned confirmation on.
 */
export function confirmGateDelete(gates: Record<string, GateDoc>, id: string): Promise<boolean> {
  const g = gates[id]
  if (!g) return Promise.resolve(false)
  const n = descendants(gates, id).length
  if (n === 0) return confirmDelete(`gate "${g.name}"`)
  return askConfirm({
    title: `Delete ${g.name} and its ${n} child gate${n === 1 ? '' : 's'}?`,
    message: `The whole branch under ${g.name} is removed. ${formatShortcut('mod+z')} brings it back (until the page is reloaded).`,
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
  if (gone.size <= 1) return Promise.resolve(gone.size === 1)
  return askConfirm({
    title: `Delete ${gone.size} gates?`,
    message: `${ids.length} selected gate${ids.length === 1 ? '' : 's'}${gone.size > ids.length ? ' and the gates under them' : ''} are removed. ${formatShortcut('mod+z')} brings them back (until the page is reloaded).`,
    confirmLabel: `Delete ${gone.size} gates`,
    danger: true,
  })
}
