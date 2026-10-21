import type { TableColumn, TableDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  buildRows,
  cellValue,
  columnIdentity,
  columnPath,
  columnTitle,
  fileNumber,
  isMetaColumn,
  isMissingColumn,
  metaColumn,
  neededStats,
  rankKeywords,
  type SampleStats,
  serializeLong,
  serializePrism,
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
  it('quotes, rounds to 4 significant digits, and leaves missing cells empty', () => {
    const csv = serializeTable(table, rows, gates)
    expect(csv).toBe('Sample,/Cells | Median (CD3),Dose\r\n"B, ""x""",1235,10\r\nA,,\r\n')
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

describe('column names', () => {
  const pl = { CD3: 'BUV395-A · CD3' }
  it('reads "Gate · Statistic (Parameter)" with the path for tooltips', () => {
    const c = col({ population: 'b', stat: 'median', param: 'CD3' })
    expect(columnIdentity(c, gates, pl)).toBe('Live · Median (BUV395-A · CD3)')
    expect(columnPath(c, gates, pl)).toBe('/Cells/Live | Median (BUV395-A · CD3)')
    expect(columnTitle({ ...c, label: 'CD3 MFI' }, gates, pl)).toBe('CD3 MFI')
    // A renamed column still knows what it is.
    expect(columnIdentity({ ...c, label: 'CD3 MFI' }, gates, pl)).toBe(
      'Live · Median (BUV395-A · CD3)',
    )
  })
  it('a column whose gate was deleted is missing: no engine request, empty cells', () => {
    const c = col({ population: 'gone', stat: 'percent_parent', missing: '/Cells/Gone' })
    expect(isMissingColumn(c, gates)).toBe(true)
    expect(columnIdentity(c, gates)).toBe('Missing population · % of parent')
    expect(columnPath(c, gates)).toContain('/Cells/Gone (deleted)')
    expect(neededStats([c], gates).populations).toEqual([null])
    expect(cellValue(c, stats, gates)).toBeNull()
    const t = { id: 't', name: 'T', groupId: 'g', columns: [c] } as TableDoc
    const r = buildRows(
      t,
      [{ id: 's1', name: 'S1', tags: {}, keywords: {} }] as never,
      { s1: stats },
      gates,
    )
    expect(serializeTable(t, r, gates)).toBe(
      'Sample,/Cells/Gone (deleted) | % of parent\r\nS1,\r\n',
    )
  })
})

describe('file numbers and shapes', () => {
  it('counts are exact, other values keep 4 significant digits', () => {
    expect(fileNumber(col({ stat: 'count' }), 123456)).toBe(123456)
    expect(fileNumber(col({ stat: 'percent_parent' }), 75.69500000000001)).toBe(75.7)
    expect(fileNumber(col({ stat: 'median' }), 0.000123456)).toBe(0.0001235)
    expect(fileNumber(col({ stat: 'median' }), null)).toBeNull()
  })
  const table = {
    id: 't',
    name: 'T',
    groupId: 'g',
    columns: [
      col({ id: 'n', population: 'a', stat: 'count' }),
      col({ id: 'p', population: 'b', stat: 'percent_parent' }),
      metaColumn('m', 'kw', '$DATE'),
    ],
  } as TableDoc
  const samples = [
    { id: 's1', name: 'S1', tags: {}, keywords: { $DATE: '01-Jan-2026' } },
    { id: 's2', name: 'S2', tags: {}, keywords: {} },
  ] as never
  const rows = buildRows(table, samples, { s1: stats, s2: stats }, gates)
  it('long format has one row per sample and column', () => {
    const lines = serializeLong(table, rows, gates).trim().split('\r\n')
    expect(lines[0]).toBe('sample,population,statistic,parameter,value')
    expect(lines).toContain('S1,/Cells,Count,,800')
    expect(lines).toContain('S1,/Cells/Live,% of parent,,25')
    expect(lines).toContain('S1,,keyword,$DATE,01-Jan-2026')
    expect(lines).toHaveLength(1 + 2 * 3)
  })
  it('Prism format has populations as rows and samples as columns', () => {
    const lines = serializePrism(table, rows, gates).trim().split('\r\n')
    expect(lines[0]).toBe('Column,S1,S2')
    expect(lines[1]).toBe('/Cells | Count,800,800')
    expect(lines[2]).toBe('/Cells/Live | % of parent,25,25')
  })
})

describe('keyword picker', () => {
  it('puts well-known and varying keywords first, per-parameter keywords last', () => {
    const r = rankKeywords([
      { keywords: { $P1N: 'FSC-A', $DATE: 'a', ZZZ: 'x', TUBE: 't1', $BEGINDATA: '1' } },
      { keywords: { $P1N: 'FSC-A', $DATE: 'b', ZZZ: 'x', TUBE: 't2', $BEGINDATA: '1' } },
    ])
    expect(r.common).toEqual(['$DATE', 'TUBE'])
    expect(r.other).toEqual(['$BEGINDATA', 'ZZZ', '$P1N'])
  })
})
