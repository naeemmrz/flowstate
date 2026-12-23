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

  it('a project cannot bring markup or a web address in as a colour or a size', () => {
    // colours are written into figure markup and style attributes as they are
    const { doc } = run(addTable, { type: 'addChart', chart: chart('a') })
    const raw = JSON.parse(JSON.stringify(doc))
    const attack =
      '#000"/><foreignObject><img src="x" onerror="alert(1)"/></foreignObject><rect fill="#000'
    raw.charts.a.palette = ['#ff0000', attack, 'rgb(1, 2, 3)']
    raw.charts.a.groupStyle = {
      g1: { color: 'url(https://example.org/p.gif)' },
      g2: { color: 'teal' },
    }
    raw.layouts = {
      l: {
        id: 'l',
        name: 'L',
        groupId: 'all-samples',
        page: { size: 'a4', orientation: 'landscape', width: 842, height: 595 },
        style: { axisFont: '10"><script>', fontFamily: 'Arial"><x', dotSize: 3 },
        pages: [
          {
            id: 'p',
            items: [{ id: 't', kind: 'text', x: 0, y: 0, w: 9, h: 9, text: 'a<b', color: attack }],
          },
        ],
      },
    }
    const sid = Object.keys(raw.samples)[0]
    if (sid) raw.samples[sid].tags = { Colour: '=not a colour' }
    const r = checkDoc(raw)
    const c = r.doc.charts?.a
    expect(c?.palette).toEqual(['#ff0000', 'rgb(1, 2, 3)'])
    expect(c?.groupStyle).toEqual({ g1: { color: '#555555' }, g2: { color: 'teal' } })
    const l = r.doc.layouts?.l
    expect(l?.style.axisFont).toBe(10)
    expect(l?.style.fontFamily).toBe('Helvetica, Arial, sans-serif')
    expect(l?.style.dotSize).toBe(3)
    const t = l?.pages[0]?.items[0] as { color?: string; text?: string }
    expect(t.color).toBe('#555555')
    expect(t.text).toBe('a<b')
    // a tag the user called "Colour" is text
    if (sid) expect(r.doc.samples[sid]?.tags).toEqual({ Colour: '=not a colour' })
    expect(JSON.stringify(r.doc)).not.toMatch(/foreignObject|example\.org|<script/)
    expect(r.notes.join(' ')).toMatch(/Reset 5 colours or sizes/)
    // the object that was read is left alone
    expect(raw.charts.a.palette).toHaveLength(3)
  })
})
