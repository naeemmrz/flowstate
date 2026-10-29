import {
  newWorkspace,
  type SampleDoc,
  type TableColumn,
  type TableDoc,
  type WorkspaceDoc,
} from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  appendTemplateColumns,
  buildRows,
  cellValue,
  columnIdentity,
  columnsFromTemplate,
  combinationColumns,
  compileFormula,
  defaultScope,
  groupViews,
  missingCells,
  neededStats,
  prismGroupKey,
  type SampleStats,
  serializePrism,
  serializeTable,
  shortNames,
  sortRows,
} from './compute'

const g = (id: string, name: string, parent: string | null) =>
  ({ id, name, parent, dims: [], shape: { kind: 'range', x: [0, 1] } }) as never
const col = (over: Partial<TableColumn>): TableColumn => ({
  id: 'c',
  population: null,
  stat: 'count',
  param: null,
  label: '',
  ...over,
})
const sample = (id: string, groupId: string, kw: Record<string, string> = {}) =>
  ({ id, name: id, groupId, keywords: kw, tags: {}, params: [] }) as never

/** Unstim (U) and Stim (S): same names, different ids; S has no CD8/Act. */
function doc(): WorkspaceDoc {
  const d = newWorkspace()
  d.groups.U = {
    id: 'U',
    name: 'Unstim',
    gates: {
      c: g('c', 'Cells', null),
      t: g('t', 'CD3+', 'c'),
      c4: g('c4', 'CD4', 't'),
      a4: g('a4', 'Act', 'c4'),
      c8: g('c8', 'CD8', 't'),
      a8: g('a8', 'Act', 'c8'),
    },
    gateOrder: ['c', 't', 'c4', 'a4', 'c8', 'a8'],
    views: {},
    tailored: {},
  }
  d.groups.S = {
    id: 'S',
    name: 'Stim',
    gates: {
      sc: g('sc', 'Cells', null),
      st: g('st', 'CD3+', 'sc'),
      s4: g('s4', 'CD4', 'st'),
      sa4: g('sa4', 'Act', 's4'),
      s8: g('s8', 'CD8', 'st'),
    },
    gateOrder: ['sc', 'st', 's4', 'sa4', 's8'],
    views: {},
    tailored: {},
  }
  d.groupOrder.push('U', 'S')
  return d
}
// Hand-made counts: all 1000, Cells 800, CD3+ 400, CD4 200, Act (CD4) 50, CD8 100, Act (CD8) 10.
const uStats: SampleStats = {
  results: {
    __all__: { count: 1000, params: {} },
    c: { count: 800, params: {} },
    t: { count: 400, params: {} },
    c4: { count: 200, params: {} },
    a4: { count: 50, params: {} },
    c8: { count: 100, params: {} },
    a8: { count: 10, params: {} },
  },
}
const sStats: SampleStats = {
  results: {
    __all__: { count: 1000, params: {} },
    sc: { count: 900, params: {} },
    st: { count: 600, params: {} },
    s4: { count: 300, params: {} },
    sa4: { count: 150, params: {} },
    s8: { count: 200, params: {} },
  },
}

describe('same-name gates', () => {
  it('get the shortest unique path suffix', () => {
    const n = shortNames(doc().groups.U?.gates ?? {})
    expect(n.a4).toBe('CD4/Act')
    expect(n.a8).toBe('CD8/Act')
    expect(n.c4).toBe('CD4')
    const gates = doc().groups.U?.gates ?? {}
    expect(columnIdentity(col({ population: 'a8' }), gates)).toBe('CD8/Act · Count')
  })
})

describe('new statistics', () => {
  const gates = doc().groups.U?.gates ?? {}
  it('% of grandparent and % of an ancestor match hand computation', () => {
    // Act (CD4) 50 / CD3+ 400 = 12.5 %
    expect(cellValue(col({ population: 'a4', stat: 'percent_grandparent' }), uStats, gates)).toBe(
      12.5,
    )
    // Act (CD4) 50 / Cells 800 = 6.25 %
    const anc = col({ population: 'a4', stat: 'percent_ancestor', ancestor: 'c' })
    expect(cellValue(anc, uStats, gates)).toBe(6.25)
    expect(columnIdentity(anc, gates)).toBe('CD4/Act · % of Cells')
    expect(neededStats([anc], gates).populations).toEqual(expect.arrayContaining(['a4', 'c']))
    const gp = neededStats([col({ population: 'a4', stat: 'percent_grandparent' })], gates)
    expect(gp.populations).toEqual(expect.arrayContaining(['a4', 'c4', 't']))
  })

  it('formulas parse A/B, A-B, A*100/B and parentheses; bad input is refused', () => {
    const v = (i: number) => [200, 100][i] ?? null
    expect(compileFormula('A/B')?.eval(v)).toBe(2)
    expect(compileFormula('a - b')?.eval(v)).toBe(100)
    expect(compileFormula('A*100/B')?.eval(v)).toBe(200)
    expect(compileFormula('(A+B)/-B')?.eval(v)).toBe(-3)
    expect(compileFormula('A/0')?.eval(v)).toBeNull()
    expect(compileFormula('A/C')?.eval(v)).toBeNull()
    expect(compileFormula('A/')).toBeNull()
    expect(compileFormula('A $ B')).toBeNull()
    expect(compileFormula('A/B')?.vars).toEqual([0, 1])
  })

  it('ratio columns are computed per row from other columns (CD4:CD8)', () => {
    const t: TableDoc = {
      id: 't',
      name: 'T',
      groupId: 'U',
      columns: [
        col({ id: 'x', population: 'c4' }),
        col({ id: 'y', population: 'c8' }),
        col({ id: 'r', stat: 'formula', formula: 'A/B', refs: ['x', 'y'] }),
        col({ id: 'p', stat: 'formula', formula: 'A*100/B', refs: ['y', 'x'] }),
      ],
    }
    const rows = buildRows(t, [sample('u1', 'U')], { u1: uStats }, doc().groups.U?.gates ?? {})
    expect(rows[0]?.cells).toEqual([200, 100, 2, 50])
  })
})

describe('tables across groups', () => {
  const d = doc()
  const table: TableDoc = {
    id: 't',
    name: 'T',
    groupId: 'U',
    scope: ['U', 'S'],
    columns: [
      col({ id: 'n', population: 'a4', path: ['Cells', 'CD3+', 'CD4', 'Act'] }),
      col({ id: 'p', population: 'a4', stat: 'percent_parent' }),
      col({ id: 'm', population: 'a8', path: ['Cells', 'CD3+', 'CD8', 'Act'] }),
    ],
  }
  const views = groupViews(d, table)
  const samples = [sample('u1', 'U'), sample('s1', 'S')]
  const rows = buildRows(
    table,
    samples,
    { u1: uStats, s1: sStats },
    d.groups.U?.gates ?? {},
    {},
    views,
  )

  it('rows of both groups share every column, resolved by path', () => {
    expect(views.S?.columns.map((c) => c.population)).toEqual(['sa4', 'sa4', 'a8'])
    expect(rows.map((r) => r.group)).toEqual(['Unstim', 'Stim'])
    expect(rows[0]?.cells).toEqual([50, 25, 10])
    expect(rows[1]?.cells.slice(0, 2)).toEqual([150, 50])
    // Stim has no CD8/Act: an empty cell that says why
    expect(rows[1]?.cells[2]).toBeNull()
    expect(rows[1]?.absent?.[2]).toBe('No population /Cells/CD3+/CD8/Act in group Stim')
    expect(rows[0]?.absent).toBeUndefined()
  })

  it('exports carry a Group column; rows sort by group', () => {
    const csv = serializeTable(table, rows, d.groups.U?.gates ?? {}).split('\r\n')
    expect(csv[0]).toBe('Sample,Group,CD4/Act · Count,CD4/Act · % of parent,CD8/Act · Count')
    expect(csv[2]).toBe('s1,Stim,150,50,')
    expect(sortRows(rows, -2, 'desc').map((r) => r.group)).toEqual(['Stim', 'Unstim'])
  })

  it('Prism grouped by group: data sets with replicate sub-columns', () => {
    const more = buildRows(
      table,
      [sample('u1', 'U'), sample('u2', 'U'), sample('s1', 'S')],
      { u1: uStats, u2: uStats, s1: sStats },
      d.groups.U?.gates ?? {},
      {},
      views,
    )
    const by = prismGroupKey('group', () => '')
    const [count] = serializePrism(table, more, d.groups.U?.gates ?? {}, {}, {}, by)
    expect(count?.csv.split('\r\n')).toEqual([
      'Population,Unstim,,Stim,',
      ',u1,u2,s1,',
      'CD4/Act,50,50,150,',
      'CD8/Act,10,10,,',
      '',
    ])
    const byKw = prismGroupKey('kw:Condition', () => '')
    expect(byKw({ sample: sample('x', 'U', { Condition: 'Stim' }), cells: [] })).toBe('Stim')
    expect(byKw({ sample: sample('x', 'U'), cells: [] })).toBe('(none)')
  })
})

describe('column picker and templates', () => {
  it('adds every population × statistic × parameter, skipping existing ones', () => {
    let n = 0
    const id = () => `n${n++}`
    const cols = combinationColumns(
      [col({ population: 'c4', stat: 'median', param: 'CD25' })],
      ['c4', 'c8', null],
      ['median', 'count', 'percent_parent'],
      ['CD25', 'CD38'],
      id,
    )
    // 3 pops × 2 params medians (−1 existing) + 3 counts + 2 % parent (none for all events)
    expect(cols).toHaveLength(5 + 3 + 2)
    expect(cols[0]).toMatchObject({ population: 'c4', stat: 'median', param: 'CD38' })
  })

  it('append keeps the existing columns first and numbers clashing headers', () => {
    const have = [col({ id: 'a', stat: 'count' }), col({ id: 'b', stat: 'count', label: 'Total' })]
    const tpl = [col({ id: 'x', stat: 'count' }), col({ id: 'y', stat: 'count', label: 'Total' })]
    const once = appendTemplateColumns(have, tpl, {})
    expect(once.map((c) => c.id)).toEqual(['a', 'b', 'x', 'y'])
    const heads = once.map((c) => c.label || columnIdentity(c, {}, {}))
    expect(once[3]?.label).toBe('Total (2)')
    expect(once[2]?.label).toMatch(/\(2\)$/)
    expect(new Set(once.map((c) => c.label || columnIdentity(c, {}, {}))).size).toBe(4)
    // applying it again keeps numbering without reusing a name
    const twice = appendTemplateColumns(
      once,
      tpl.map((c) => ({ ...c, id: `${c.id}2` })),
      {},
    )
    expect(twice).toHaveLength(6)
    expect(twice[5]?.label).toBe('Total (3)')
    expect(heads).toHaveLength(4)
  })

  it('a template applies to another group by path, with new ids and formula refs', () => {
    const d = doc()
    let n = 0
    const out = columnsFromTemplate(
      d,
      'S',
      [
        col({ id: 'x', population: 'a4', path: ['Cells', 'CD3+', 'CD4', 'Act'] }),
        col({ id: 'y', population: 'c4' }),
        col({ id: 'r', stat: 'formula', formula: 'A/B', refs: ['x', 'y'] }),
      ],
      () => `new${n++}`,
    )
    expect(out.map((c) => c.population)).toEqual(['sa4', 's4', null])
    expect(out.map((c) => c.id)).toEqual(['new0', 'new1', 'new2'])
    expect(out[2]?.refs).toEqual(['new0', 'new1'])
  })
})

describe('new table rows and missing cells', () => {
  const only = (d: WorkspaceDoc) => {
    d.groupOrder = ['U', 'S']
    return d
  }
  it('default scope: every group that has the columns populations by path', () => {
    const d = only(doc())
    const cols = [col({ population: 'c', path: ['Cells'] }), col({ id: 'd', population: 'c4' })]
    expect(defaultScope(d, 'U', cols)).toBe('all')
    // Act under CD8 exists only in Unstim: no other group qualifies
    expect(defaultScope(d, 'U', [col({ population: 'a8' })])).toBeUndefined()
    expect(defaultScope(d, 'U', [])).toBe('all')
    if (d.groups.S) d.groups.S.controls = true
    expect(defaultScope(d, 'U', cols)).toBeUndefined()
  })
  it('default scope: an empty group does not stop the table taking every group', () => {
    const d = only(doc())
    const cols = [col({ population: 'c', path: ['Cells'] })]
    d.groups.E = {
      ...(d.groups.S as NonNullable<typeof d.groups.S>),
      id: 'E',
      name: 'Empty',
      gates: {},
      gateOrder: [],
    }
    d.groupOrder = ['E', 'U', 'S']
    for (const [id, groupId] of [
      ['u1', 'U'],
      ['s1', 'S'],
    ] as const)
      d.samples[id] = { id, groupId } as WorkspaceDoc['samples'][string]
    expect(defaultScope(d, 'U', cols)).toBe('all')
    // without the empty group's exemption it would list U and S only
    delete d.samples.s1
    expect(defaultScope(d, 'U', cols)).toBeUndefined()
  })
  it('lists the cells of a sample with no statistics, with the reason', () => {
    const d = doc()
    const table = {
      id: 't',
      name: 'T',
      groupId: 'U',
      scope: ['U', 'S'],
      columns: [
        col({ id: 'n' }),
        col({ id: 'cd8', population: 'c8' }),
        col({ id: 'a8c', population: 'a8' }),
      ],
    } as never as TableDoc
    const samples = [sample('u1', 'U'), sample('s1', 'S')] as never as SampleDoc[]
    const byId = Object.fromEntries(samples.map((x) => [x.id, x]))
    const views = groupViews(d, table)
    const m = missingCells(table, ['u1', 's1'], { u1: uStats }, views, byId, { s1: 'boom' })
    // s1 has no statistics: its Stim group has no Act (CD8) so that cell is "absent", not missing
    expect(m).toEqual([
      { sampleId: 's1', columnId: 'n', reason: 'boom' },
      { sampleId: 's1', columnId: 'cd8', reason: 'boom' },
    ])
    const rows = buildRows(table, samples, { u1: uStats }, d.groups.U?.gates ?? {}, {}, views)
    expect(rows[0]?.missing).toBeUndefined()
    expect(rows[1]?.missing?.map((x) => x.columnId)).toEqual(['n', 'cd8'])
  })
})
