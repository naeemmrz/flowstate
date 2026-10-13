import type { TableColumn, TableDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  buildRows,
  cellValue,
  isMetaColumn,
  metaColumn,
  neededStats,
  type SampleStats,
  serializeTable,
  sortRows,
  templateCountsAndParent,
} from './compute'

const gates = {
  a: { id: 'a', name: 'Cells', parent: null },
  b: { id: 'b', name: 'Live', parent: 'a' },
} as never
const col = (over: Partial<TableColumn>): TableColumn => ({
  id: 'c',
  population: null,
  stat: 'count',
  param: null,
  label: '',
  ...over,
})
const stats: SampleStats = {
  results: {
    __all__: { count: 1000, params: {} },
    a: { count: 800, params: { CD3: { median: 1234.5678 } } },
    b: { count: 200, params: {} },
  },
}

describe('table cells', () => {
  it('derives % of parent and % of total from counts', () => {
    expect(cellValue(col({ population: 'b', stat: 'percent_parent' }), stats, gates)).toBe(25)
    expect(cellValue(col({ population: 'a', stat: 'percent_parent' }), stats, gates)).toBe(80)
    expect(cellValue(col({ population: 'b', stat: 'percent_total' }), stats, gates)).toBe(20)
  })
  it('reads value statistics and returns null when data is missing', () => {
    expect(cellValue(col({ population: 'a', stat: 'median', param: 'CD3' }), stats, gates)).toBe(
      1234.5678,
    )
    expect(
      cellValue(col({ population: 'a', stat: 'median', param: 'CD4' }), stats, gates),
    ).toBeNull()
    expect(cellValue(col({ population: 'a' }), undefined, gates)).toBeNull()
  })
  it('percent of an empty parent is null, not NaN', () => {
    const empty: SampleStats = {
      results: {
        __all__: { count: 10, params: {} },
        a: { count: 0, params: {} },
        b: { count: 0, params: {} },
      },
    }
    expect(cellValue(col({ population: 'b', stat: 'percent_parent' }), empty, gates)).toBeNull()
  })
})

describe('table requests', () => {
  it('asks the engine only for what the columns need, including parents', () => {
    const n = neededStats(
      [
        col({ population: 'b', stat: 'percent_parent' }),
        col({ population: 'a', stat: 'median', param: 'CD3' }),
        metaColumn('m', 'kw', '$DATE'),
      ],
      gates,
    )
    expect(n.populations.sort()).toEqual([null, 'a', 'b'].sort())
    expect(n.params).toEqual(['CD3'])
    expect(n.stats).toEqual(['count', 'median'])
  })
  it('recognises keyword columns', () => {
    expect(isMetaColumn(metaColumn('m', 'tag', 'Condition'))).toBe(true)
    expect(isMetaColumn(col({}))).toBe(false)
  })
  it('template adds count and %parent per gate', () => {
    let i = 0
    const t = templateCountsAndParent(gates, ['a', 'b'], () => `id${i++}`)
    expect(t.map((c) => c.stat)).toEqual([
      'count',
      'count',
      'percent_parent',
      'count',
      'percent_parent',
    ])
  })
})

describe('serialisation and sorting', () => {
  const table = {
    id: 't',
    name: 'T',
    groupId: 'g',
    columns: [
      col({ population: 'a', stat: 'median', param: 'CD3' }),
      metaColumn('m', 'tag', 'Dose'),
    ],
  } as TableDoc
  const samples = [
    { id: 's1', name: 'B, "x"', tags: { Dose: '10' }, keywords: {} },
    { id: 's2', name: 'A', tags: {}, keywords: {} },
  ] as never
  const rows = buildRows(table, samples, { s1: stats, s2: undefined }, gates)
  it('quotes, keeps full precision, and leaves missing cells empty', () => {
    const csv = serializeTable(table, rows, gates)
    expect(csv).toBe('Sample,/Cells | Median (CD3),Dose\r\n"B, ""x""",1234.5678,10\r\nA,,\r\n')
    expect(serializeTable(table, rows, gates, '\t').split('\r\n')[0]).toBe(
      'Sample\t/Cells | Median (CD3)\tDose',
    )
  })
  it('sorts numbers with missing values last, and by sample name', () => {
    expect(sortRows(rows, 0, 'asc').map((r) => r.sample.id)).toEqual(['s1', 's2'])
    expect(sortRows(rows, 0, 'desc').map((r) => r.sample.id)).toEqual(['s1', 's2'])
    expect(sortRows(rows, -1, 'asc').map((r) => r.sample.id)).toEqual(['s2', 's1'])
  })
})
