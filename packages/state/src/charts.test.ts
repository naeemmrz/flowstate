import { describe, expect, it } from 'vitest'
import { apply, type Command, type History, undo } from './commands'
import { type ChartDoc, newWorkspace, type WorkspaceDoc } from './document'
import { checkDoc } from './validate'

const chart = (id: string, tableId = 't1'): ChartDoc => ({
  id,
  name: `Chart ${id}`,
  tableId,
  columnIds: ['c1'],
  kind: 'box',
  groupBy: 'group',
})

/** Runs commands in order, keeping the undo history. */
function run(...cmds: Command[]): { doc: WorkspaceDoc; history: History } {
  let doc = newWorkspace()
  const history: History = { past: [], future: [] }
  for (const cmd of cmds) {
    const r = apply(doc, cmd)
    doc = r.doc
    history.past.push(r.entry)
  }
  return { doc, history }
}
const addTable: Command = {
  type: 'addTable',
  table: { id: 't1', name: 'T', groupId: 'all', columns: [] },
}

describe('charts', () => {
  it('add, update, remove, and undo', () => {
    const { doc, history } = run(
      addTable,
      { type: 'addChart', chart: chart('a') },
      { type: 'updateChart', chart: { ...chart('a'), kind: 'bar', stats: true } },
      { type: 'removeChart', id: 'a' },
    )
    expect(doc.charts?.a).toBeUndefined()
    expect(doc.chartOrder).toEqual([])
    const back = undo(doc, history).doc
    expect(back.charts?.a?.kind).toBe('bar')
    expect(back.chartOrder).toEqual(['a'])
  })
  it('deleting a table deletes its charts', () => {
    const { doc } = run(
      addTable,
      { type: 'addChart', chart: chart('a') },
      { type: 'removeTable', id: 't1' },
    )
    expect(doc.charts).toEqual({})
    expect(doc.chartOrder).toEqual([])
  })
  it('survive a save and reload; unreadable charts are dropped', () => {
    const { doc } = run(addTable, { type: 'addChart', chart: chart('a') })
    const raw = JSON.parse(JSON.stringify(doc))
    raw.charts.bad = { id: 'bad', tableId: 'gone', kind: 'box', columnIds: [] }
    const back = checkDoc(raw).doc
    expect(Object.keys(back.charts ?? {})).toEqual(['a'])
    expect(back.chartOrder).toEqual(['a'])
  })
})
