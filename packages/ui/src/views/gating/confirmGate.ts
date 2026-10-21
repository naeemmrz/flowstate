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
