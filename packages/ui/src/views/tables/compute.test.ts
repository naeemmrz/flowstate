import type { TableColumn, TableDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  ALL_KEY,
  absoluteCount,
  asciiText,
  beadsSetup,
  buildRows,
  cellValue,
  columnIdentity,
  columnLabel,
  columnPath,
  columnTitle,
  combinationColumns,
  fileNumber,
  formatCell,
  formatStat,
  geomeanBasis,
  geomeanCellNote,
  isMetaColumn,
  isMissingColumn,
  metaColumn,
  neededStats,
  pickGatedGroup,
  pickTableGroup,
  plainFileName,
  rankKeywords,
  type SampleStats,
  SCALE_SUFFIX,
  samplesWith,
  serializeLong,
  serializeNotes,
  serializePrism,
  serializeTable,
  sortRows,
  subsampleNotes,
  type TableRow,
  tailoredOnPath,
  templateCountsAndParent,
  uniqueTableName,
  withoutScaleColumns,
  withScaleNames,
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
  it('quotes, writes full precision with Auto decimals, and leaves missing cells empty', () => {
    const csv = serializeTable(table, rows, gates)
    expect(csv).toBe('Sample,Cells · Median (CD3),Dose\n"B, ""x""",1234.5678,10\nA,,\n')
    expect(serializeTable(table, rows, gates, '\t').split('\n')[0]).toBe(
      'Sample\tCells · Median (CD3)\tDose',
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
    expect(columnPath(c, gates, pl)).toBe('/Cells/Live · Median (BUV395-A · CD3)')
    expect(columnTitle({ ...c, label: 'CD3 MFI' }, gates, pl)).toBe('CD3 MFI')
    // A renamed column still knows what it is.
    expect(columnIdentity({ ...c, label: 'CD3 MFI' }, gates, pl)).toBe(
      'Live · Median (BUV395-A · CD3)',
    )
  })
  it('a column whose gate was deleted is missing: no engine request, empty cells', () => {
    const c = col({ population: 'gone', stat: 'percent_parent', missing: '/Cells/Gone' })
    expect(isMissingColumn(c, gates)).toBe(true)
    expect(columnIdentity(c, gates)).toBe('Gone (deleted) · % of parent')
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
    expect(serializeTable(t, r, gates)).toBe('Sample,Gone (deleted) · % of parent\nS1,\n')
    // a renamed column of a deleted population is still marked in files
    expect(columnLabel({ ...c, label: 'Gone %' }, gates)).toBe('Gone % (deleted)')
    expect(columnLabel(c, gates, {}, { headerPaths: true })).toBe(
      '/Cells/Gone (deleted) · % of parent',
    )
  })
  it('headers: short names by default, full paths or ASCII on request', () => {
    const c = col({ population: 'b', stat: 'median', param: 'CD3' })
    expect(columnLabel(c, gates, pl)).toBe('Live · Median (BUV395-A · CD3)')
    expect(columnLabel(c, gates, pl, { headerPaths: true })).toBe(
      '/Cells/Live · Median (BUV395-A · CD3)',
    )
    expect(columnLabel(c, gates, pl, { ascii: true })).toBe('Live - Median (BUV395-A - CD3)')
    expect(columnLabel({ ...c, label: 'CD3 µ' }, gates, pl, { ascii: true })).toBe('CD3 u')
  })
})

describe('file numbers and shapes', () => {
  it('counts are exact, other values keep 4 significant digits', () => {
    expect(fileNumber(col({ stat: 'count' }), 123456)).toBe('123456')
    // Auto decimals: files keep the full value without float noise; only the screen rounds
    expect(fileNumber(col({ stat: 'percent_parent' }), 75.69500000000001)).toBe('75.695')
    expect(fileNumber(col({ stat: 'percent_parent' }), 90.45299999999999)).toBe('90.453')
    expect(fileNumber(col({ stat: 'median' }), 0.000123456)).toBe('0.000123456')
    expect(fileNumber(col({ stat: 'median' }), 149.980942)).toBe('149.980942')
    expect(fileNumber(col({ stat: 'median' }), 1234.5678)).toBe('1234.5678')
    expect(fileNumber(col({ stat: 'median' }), -0)).toBe('0')
    expect(fileNumber(col({ stat: 'median' }), 1234.5678, 2)).toBe('1234.57')
    expect(fileNumber(col({ stat: 'median' }), null)).toBeNull()
  })
  it('Auto gives percentages one number of decimals per column', () => {
    const pct = [71.5234, 0.06905, 27.3].map((v) => formatStat(v, 'percent_parent'))
    expect(pct).toEqual(['71.52', '0.07', '27.30'])
    expect(formatStat(100, 'percent_total')).toBe('100.00')
    expect(formatStat(0, 'percent_parent')).toBe('0.00')
    expect(formatStat(0.00123, 'percent_parent')).toBe('0.0012')
    expect(formatStat(12.3456, 'cv')).toBe('12.35')
    expect(formatStat(0.000123456, 'median')).toBe('0.0001235')
  })
  it('fixed decimals apply to every value but counts, in the grid and in files alike', () => {
    expect(formatStat(75.695, 'percent_parent', 1)).toBe('75.7')
    expect(formatStat(75.695, 'percent_parent', 0)).toBe('76')
    expect(formatStat(1234.5678, 'median', 2)).toBe('1234.57')
    expect(formatStat(-0.001, 'mean', 2)).toBe('0.00')
    expect(formatStat(1234.6, 'count', 3)).toBe('1235')
    expect(formatStat(null, 'median', 2)).toBe('')
    const c = col({ stat: 'percent_parent' })
    expect(formatCell(c, 75.695, 3)).toBe('75.695%')
    expect(fileNumber(c, 75.695, 3)).toBe('75.695')
    expect(formatCell(col({ stat: 'count' }), 50000, 2)).toBe((50000).toLocaleString())
    expect(formatCell(c, null)).toBe('—')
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
    const lines = serializeLong(table, rows, gates).trim().split('\n')
    expect(lines[0]).toBe(
      'sample,population,population_name,statistic,parameter,label,value,tailored',
    )
    expect(lines).toContain('S1,/Cells,Cells,Count,,,800,')
    expect(lines).toContain('S1,/Cells/Live,Live,% of parent,,,25,')
    expect(lines).toContain('S1,,,keyword,$DATE,$DATE,01-Jan-2026,')
    expect(lines).toHaveLength(1 + 2 * 3)
  })
  it('long format keeps the statistic when a column is renamed', () => {
    const t = {
      ...table,
      columns: table.columns.map((c) => (c.id === 'p' ? { ...c, label: 'Live %' } : c)),
    }
    const lines = serializeLong(t, buildRows(t, samples, { s1: stats }, gates), gates).split('\n')
    expect(lines).toContain('S1,/Cells/Live,Live,% of parent,,Live %,25,')
  })
  it('Prism: one grouped table per statistic, populations as rows, samples as columns', () => {
    const t = {
      ...table,
      columns: [...table.columns, col({ id: 'q', population: 'a', stat: 'percent_parent' })],
    }
    const parts = serializePrism(t, buildRows(t, samples, { s1: stats, s2: stats }, gates), gates)
    expect(parts.map((p) => p.statistic)).toEqual(['Count', '% of parent'])
    expect(parts[0]?.csv).toBe('Population,S1,S2\nCells,800,800\n')
    expect(parts[1]?.csv).toBe('Population,S1,S2\nLive,25,25\nCells,80,80\n')
    expect(plainFileName('Counts and % parent')).toBe('Counts_and_pct_parent')
    expect(plainFileName('% of parent')).toBe('pct_of_parent')
  })
  it('Prism: honours Decimals and writes no float noise with Auto', () => {
    const t = { ...table, columns: [col({ id: 'q', population: 'a', stat: 'percent_parent' })] }
    const r = buildRows(t, samples, { s1: stats, s2: stats }, gates)
    for (const row of r) row.cells = [90.45299999999999]
    expect(serializePrism(t, r, gates)[0]?.csv).toContain('Cells,90.453,90.453')
    expect(serializePrism({ ...t, decimals: 1 }, r, gates)[0]?.csv).toContain('Cells,90.5,90.5')
  })
})

describe('superscripts in text files', () => {
  it('asciiText keeps the exponent readable and spaces do not creep in', () => {
    expect(asciiText('CD3 10³')).toBe('CD3 10^3')
    expect(asciiText('x 10 ⁻²')).toBe('x 10^-2')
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

describe('new tables', () => {
  const doc = {
    groupOrder: ['all', 'g1', 'g2'],
    groups: {
      all: { gateOrder: [] },
      g1: { gateOrder: ['x'] },
      g2: { gateOrder: ['x', 'y'] },
    },
    sampleOrder: ['s1', 's2', 's3'],
    samples: { s1: { groupId: 'g1' }, s2: { groupId: 'g2' }, s3: { groupId: 'g2' } },
  } as never
  it('bind to the selected group with samples, else the group with most samples', () => {
    expect(pickTableGroup(doc, ['g1'])).toBe('g1')
    expect(pickTableGroup(doc, ['all', null])).toBe('g2')
    expect(pickTableGroup(doc, [undefined, 'g1'])).toBe('g1')
    expect(pickTableGroup(doc, [])).toBe('g2')
  })
  it('never reuse a name', () => {
    expect(uniqueTableName([], 'T')).toBe('T')
    expect(uniqueTableName([{ name: 'T' }, { name: 'T (2)' }], 'T')).toBe('T (3)')
  })
})

describe('tailored gates in tables', () => {
  const table = {
    id: 't',
    name: 'T',
    groupId: 'g',
    columns: [
      col({ id: 'n', population: 'a', stat: 'count' }),
      col({ id: 'p', population: 'b', stat: 'percent_parent' }),
      col({ id: 'z', population: null, stat: 'count' }),
    ],
  } as TableDoc
  const samples = [
    { id: 's1', name: 'S1', tags: {}, keywords: {} },
    { id: 's2', name: 'S2', tags: {}, keywords: {} },
  ] as never
  const rows = buildRows(table, samples, { s1: stats, s2: stats }, gates, { s2: { a: {} } })
  it('flag the cells whose population path has a tailored gate', () => {
    expect(tailoredOnPath(col({ population: 'b' }), gates, { a: {} })).toEqual(['Cells'])
    expect(rows[0]?.tailored).toEqual([[], [], []])
    expect(rows[1]?.tailored).toEqual([['Cells'], ['Cells'], []])
  })
  it('data files carry no footnote unless asked; long CSV has a tailored column', () => {
    expect(serializeTable(table, rows, gates).split('\n')).toHaveLength(4)
    expect(serializeTable(table, rows, gates)).not.toContain('†')
    const wide = serializeTable(table, rows, gates, ',', {}, { notes: true }).split('\n')
    expect(wide.slice(3)).toEqual(['', '† Gate tailored for S2: Cells', ''])
    expect(serializeNotes(table, rows)).toBe('† Gate tailored for S2: Cells\n')
    const long = serializeLong(table, rows, gates).split('\n')
    expect(long[0]?.endsWith(',value,tailored')).toBe(true)
    expect(long).toContain('S2,/Cells,Cells,Count,,,800,Cells')
    expect(long).toContain('S1,/Cells,Cells,Count,,,800,')
    expect(serializePrism(table, rows, gates)[0]?.csv).not.toContain('†')
    const prism = serializePrism(table, rows, gates, {}, { notes: true })
    expect(prism[0]?.csv).toContain('\n\n† Gate tailored for S2: Cells\n')
    expect(serializeTable(table, rows, gates, ',', {}, { ascii: true, notes: true })).toContain(
      '* Gate tailored for S2: Cells',
    )
  })
})

describe('subsampled samples', () => {
  const row = (name: string, every?: number) =>
    ({ sample: { name, ...(every ? { every } : {}) }, cells: [] }) as unknown as TableRow
  it('get a footnote saying what their counts come from', () => {
    expect(subsampleNotes([row('A'), row('B', 2), row('C', 3)])).toEqual([
      '‡ Subsample for B: every 2nd event: counts are from half the events',
      '‡ Subsample for C: every 3rd event: counts are from 1/3 of the events',
    ])
    expect(subsampleNotes([row('B', 2)], { ascii: true })[0]?.startsWith('# Subsample')).toBe(true)
    expect(subsampleNotes([row('A')])).toEqual([])
  })
})

describe('statistics space and geometric mean', () => {
  const gm = col({ population: 'a', stat: 'geomean', param: 'CD3' })
  const r = (n: number, total = 800): SampleStats => ({
    results: {
      __all__: { count: 1000, params: {} },
      a: {
        count: total,
        params: { CD3: { geomean: 10, geomean_n: n }, [`CD3${SCALE_SUFFIX}`]: { median: 0.5 } },
      },
    },
  })
  it('asks for data and scale values separately, and for the geomean basis', () => {
    const n = neededStats(
      [
        gm,
        col({ id: 'd', population: 'a', stat: 'median', param: 'CD3', space: 'scale' }),
        col({ id: 'e', population: 'a', stat: 'mean', param: 'CD4' }),
      ],
      gates,
    )
    expect(n.params).toEqual(['CD3', 'CD4'])
    expect(n.stats).toEqual(['count', 'geomean', 'geomean_n', 'mean'])
    expect(n.scaleParams).toEqual(['CD3'])
    expect(n.scaleStats).toEqual(['count', 'median'])
    expect(neededStats([gm], gates).scaleStats).toEqual([])
  })
  it('reads scale columns from their own results', () => {
    const c = col({ population: 'a', stat: 'median', param: 'CD3', space: 'scale' })
    expect(cellValue(c, r(700), gates)).toBe(0.5)
    expect(
      cellValue(col({ population: 'a', stat: 'median', param: 'CD3' }), r(700), gates),
    ).toBeNull()
  })
  it('names the space in headers and exports', () => {
    const c = col({ population: 'a', stat: 'median', param: 'CD3', space: 'scale' })
    expect(columnIdentity(c, gates, { CD3: 'CD3' })).toBe('Cells · Median (CD3) (scale)')
    expect(columnIdentity(col({ population: 'a', stat: 'median', param: 'CD3' }), gates)).toBe(
      'Cells · Median (CD3)',
    )
    const t = { id: 't', name: 'T', groupId: 'g', columns: [c] } as unknown as TableDoc
    const row = { sample: { name: 'S' }, cells: [0.5] } as unknown as TableRow
    expect(serializeTable(t, [row], gates).split('\n')[0]).toContain('(scale)')
    expect(serializeLong(t, [row], gates).split('\n')[0]).toContain(',space')
    expect(serializePrism(t, [row], gates)[0]?.statistic).toContain('(scale)')
  })
  it('names the scale of "(scale)" columns, and LIMS leaves them out unless asked', () => {
    const c = col({ population: 'a', stat: 'median', param: 'CD3', space: 'scale' })
    const d = col({ population: 'a', stat: 'median', param: 'CD3' })
    const logicle = { type: 'logicle', t: 262144, w: 0.5, m: 4.5, a: 0 } as const
    const pl = withScaleNames({ CD3: 'CD3' }, [c], () => [logicle, logicle])
    expect(columnIdentity(c, gates, pl)).toBe('Cells · Median (CD3) (logicle 0-1)')
    // samples on different kinds of scale: just "scale"
    const mixed = withScaleNames({ CD3: 'CD3' }, [c], () => [logicle, { type: 'linear' }])
    expect(columnIdentity(c, gates, mixed)).toBe('Cells · Median (CD3) (scale)')
    // a sample without the parameter does not count (it has no scale for it)
    const has = { params: [{ name: 'CD3' }] } as never
    const mapped = { params: [{ name: 'PE-Cy7-A' }], paramMap: { CD3: 'PE-Cy7-A' } } as never
    const lacks = { params: [{ name: 'FSC-A' }] } as never
    expect(samplesWith([has, lacks, mapped], 'CD3')).toEqual([has, mapped])
    const t = { id: 't', name: 'T', groupId: 'g', columns: [d, c] } as unknown as TableDoc
    const row = { sample: { name: 'S' }, cells: [700, 0.5] } as unknown as TableRow
    const lims = withoutScaleColumns(t, [row])
    expect(lims.table.columns).toEqual([d])
    expect(lims.rows[0]?.cells).toEqual([700])
  })
  it('CSV for Excel rounds as on screen with Decimals Auto; plain CSV keeps full precision', () => {
    const p = col({ population: 'a', stat: 'percent_parent' })
    const t = { id: 't', name: 'T', groupId: 'g', columns: [p] } as unknown as TableDoc
    const row = { sample: { name: 'S' }, cells: [99.997932260866] } as unknown as TableRow
    expect(serializeTable(t, [row], gates)).toContain('99.997932260866')
    expect(serializeTable(t, [row], gates, ',', {}, { rounded: true })).toContain('S,100.00')
    expect(serializeTable(t, [row], gates, ',', {}, { rounded: true, decimals: 3 })).toContain(
      'S,99.998',
    )
  })
  it('states what the geometric mean is taken over, and flags exclusions above 1 %', () => {
    // 700 of 800 events are > 0: 12.5 % excluded
    expect(geomeanCellNote(gm, r(700))).toMatch(/12\.5 % of the events \(100 of 800\)/)
    expect(geomeanCellNote(gm, r(795))).toBeNull() // 0.6 % excluded
    expect(geomeanCellNote(col({ stat: 'median', param: 'CD3' }), r(700))).toBeNull()
    expect(geomeanBasis([[gm, r(759)]])).toBe('of events > 0 (n = 759, 94.9 %)')
    expect(
      geomeanBasis([
        [gm, r(700)],
        [gm, r(800)],
      ]),
    ).toBe('of events > 0 (n = 1,500, 93.8 %)')
    const t = { id: 't', name: 'T', groupId: 'g', columns: [gm] } as unknown as TableDoc
    const row = { sample: { name: 'S' }, cells: [10] } as unknown as TableRow
    expect(serializeTable(t, [row], gates)).not.toContain('events > 0 only')
    expect(serializeTable(t, [row], gates, ',', {}, { notes: true })).toContain('events > 0 only')
  })
  it('keeps data and scale columns of the same combination apart', () => {
    let i = 0
    const cols = combinationColumns([], ['a'], ['median'], ['CD3'], () => `n${i++}`, 'scale')
    expect(cols[0]?.space).toBe('scale')
    expect(combinationColumns(cols, ['a'], ['median'], ['CD3'], () => `m${i++}`, 'scale')).toEqual(
      [],
    )
    expect(combinationColumns(cols, ['a'], ['median'], ['CD3'], () => `m${i++}`)).toHaveLength(1)
    expect(
      combinationColumns([], ['a'], ['count'], [], () => 'x', 'scale')[0]?.space,
    ).toBeUndefined()
  })
})

describe('LIMS-clean CSV', () => {
  const gates = {
    a: { id: 'a', name: 'CD4− CD8+', parent: null },
    b: { id: 'b', name: 'T cells', parent: null },
  } as unknown as Record<string, never>
  const table = {
    id: 't',
    name: 'T',
    groupId: 'g',
    columns: [
      col({ id: 'c1', population: 'a', stat: 'count' }),
      col({ id: 'c2', population: 'b', stat: 'percent_parent' }),
    ],
  } as TableDoc
  const rows = [
    {
      sample: { name: 'Pätient 1' },
      cells: [1234, 74.9533333333333],
      tailored: [['CD4− CD8+'], []],
    },
  ] as unknown as TableRow[]
  const lims = { ascii: true, lims: true } as const

  it('has one ASCII header row, pct for %, no footnote rows and LF endings', () => {
    const csv = serializeTable(table, rows, gates, ',', {}, lims)
    expect(csv).toBe('Sample,CD4- CD8+ - Count,T cells - pct of parent\nPatient 1,1234,74.95\n')
    expect(csv).not.toContain('\r')
    // eslint-disable-next-line no-control-regex
    expect(/^[\x20-\x7e\n]*$/.test(csv)).toBe(true)
    expect(csv.trimEnd().split('\n')).toHaveLength(2)
  })
  it('rounds as the Decimals control says (screen rounding on Auto)', () => {
    const fixed = serializeTable(table, rows, gates, ',', {}, { ...lims, decimals: 1 })
    expect(fixed.split('\n')[1]).toBe('Patient 1,1234,75.0')
    // the plain CSV keeps full precision on Auto
    expect(serializeTable(table, rows, gates).split('\n')[1]).toBe(
      'Pätient 1,1234,74.9533333333333',
    )
  })
  it('the Excel variant is CRLF', () => {
    const csv = serializeTable(table, rows, gates, ',', {}, { eol: '\r\n' })
    expect(csv.split('\r\n')).toHaveLength(3)
    expect(csv).not.toMatch(/[^\r]\n/)
  })
})

describe('absolute counts', () => {
  it('is events / beads events x beads per test / volume', () => {
    // 2000 cells, 500 bead events, 50000 beads per test, 100 uL: 2000/500 x 50000/100 = 2000
    expect(absoluteCount(2000, 500, 50000, 100)).toBe(2000)
    expect(absoluteCount(1000, 250, 1000, 50)).toBe(80)
    expect(absoluteCount(10, 0, 1000, 50)).toBeNull()
    expect(absoluteCount(null, 100, 1000, 50)).toBeNull()
    expect(absoluteCount(10, 100, 1000, 0)).toBeNull()
  })
  it('reads beads per test and volume from tags, then keywords', () => {
    const s = (tags: Record<string, string>, keywords: Record<string, string> = {}) =>
      ({ tags, keywords }) as never
    expect(beadsSetup(s({ beads_per_test: '50,000', 'Volume (uL)': '100' }))).toEqual({
      perTest: 50000,
      volume: 100,
    })
    expect(beadsSetup(s({}, { 'Beads per test': '1000', volume_ul: '50' }))).toEqual({
      perTest: 1000,
      volume: 50,
    })
    expect(beadsSetup(s({ beads_per_test: '1000' }))).toBeNull()
  })
  it('fills the column from the beads population and the sample setup', () => {
    const gates = {
      cd4: { id: 'cd4', name: 'CD4', parent: null },
      beads: { id: 'beads', name: 'Beads', parent: null },
    } as unknown as Record<string, never>
    const c = col({ id: 'x', population: 'cd4', stat: 'absolute_count', ancestor: 'beads' })
    const stats = {
      results: {
        [ALL_KEY]: { count: 10000, params: {} },
        cd4: { count: 2000, params: {} },
        beads: { count: 500, params: {} },
      },
    }
    const t = { id: 't', name: 'T', groupId: 'g', columns: [c] } as TableDoc
    const ok = {
      id: 's1',
      name: 'S1',
      tags: { beads_per_test: '50000', volume_ul: '100' },
      keywords: {},
    }
    const no = { id: 's2', name: 'S2', tags: {}, keywords: {} }
    const rows = buildRows(t, [ok, no] as never, { s1: stats, s2: stats }, gates)
    expect(rows[0]?.cells).toEqual([2000])
    expect(rows[1]?.cells).toEqual([null])
    expect(rows[1]?.absent?.[0]).toContain('beads_per_test')
    expect(neededStats([c], gates).populations).toContain('beads')
    expect(columnIdentity(c, gates)).toContain('Absolute count (cells/µL)')
  })
})

describe('counts table group', () => {
  it('picks a group that has gates, not an ungated preferred one', () => {
    const g = (id: string, gated: boolean) => ({ id, name: id, gateOrder: gated ? ['x'] : [] })
    const doc = {
      groups: { all: g('all', true), cytof: g('cytof', false) },
      groupOrder: ['all', 'cytof'],
      samples: {
        a: { id: 'a', groupId: 'all' },
        b: { id: 'b', groupId: 'cytof' },
        c: { id: 'c', groupId: 'cytof' },
      },
      sampleOrder: ['a', 'b', 'c'],
    } as never
    expect(pickTableGroup(doc, ['cytof'])).toBe('cytof')
    expect(pickGatedGroup(doc, ['cytof'])).toBe('all')
    expect(pickGatedGroup(doc, ['all'])).toBe('all')
  })
})
