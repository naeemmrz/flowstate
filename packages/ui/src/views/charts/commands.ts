import { useWorkspace } from '@flowstate/state'
import { getDefaultStore } from 'jotai'
import { commands } from '../../commands/registry'
import { viewAtom } from '../../shell/atoms'
import { selectedChartAtom, selectedTableAtom, tablesModeAtom } from '../tables/state'

/**
 * Palette entries "Open chart: <name>" for the saved charts, kept in step with the document.
 * Called once by the shell's command list.
 */
export function installChartCommands(): void {
  if (typeof window === 'undefined') return
  const store = getDefaultStore()
  const live = new Map<string, { name: string; off: () => void }>()
  const sync = () => {
    const { charts, chartOrder } = useWorkspace.getState().doc
    const want = new Map(
      (chartOrder ?? []).flatMap((id) => (charts?.[id] ? [[id, charts[id]]] : [])),
    )
    for (const [id, c] of live)
      if (want.get(id)?.name !== c.name) {
        c.off()
        live.delete(id)
      }
    for (const [id, c] of want) {
      if (live.has(id)) continue
      const off = commands.register({
        id: `charts.open.${id}`,
        title: `Open chart: ${c.name}`,
        group: 'Tables',
        run: () => {
          store.set(selectedTableAtom, c.tableId)
          store.set(selectedChartAtom, id)
          store.set(tablesModeAtom, 'charts')
          store.set(viewAtom, 'tables')
        },
      })
      live.set(id, { name: c.name, off })
    }
  }
  sync()
  useWorkspace.subscribe(sync)
}
