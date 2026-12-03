import type { GateDoc, TableColumn, TableDoc } from '@flowstate/state'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { TableRow } from '../views/tables/compute'
import { colName, sheetNames, tableSheet, xlsxWorkbook } from './xlsx'

const gates: Record<string, GateDoc> = {
  a: { id: 'a', name: 'Cells', parent: null, dims: [], shape: { kind: 'range', x: [0, 1] } },
}
const col = (id: string, stat: TableColumn['stat'], param: string | null = null): TableColumn => ({
  id,
  population: 'a',
  stat,
  param,
  label: '',
})
const table = (decimals?: number): TableDoc => ({
  id: 't',
  name: 'Counts: T cells',
  groupId: 'g',
  columns: [
    col('n', 'count'),
    col('p', 'percent_parent'),
    col('m', 'median', 'CD3'),
    { ...col('k', 'count', 'tag:Dose'), population: null },
  ],
  ...(decimals === undefined ? {} : { decimals }),
})
const rows: TableRow[] = [
  {
    sample: { id: 's1', name: 'S1 & <x>' },
    cells: [12345, 71.523456, 1234.5678, '10'],
  } as unknown as TableRow,
  {
    sample: { id: 's2', name: 'S2' },
    cells: [null, null, null, ''],
    absent: [null, 'This group has no population /Cells', null, null],
    missing: [{ sampleId: 's2', columnId: 'n', reason: 'Not computed: the file is missing' }],
  } as unknown as TableRow,
]
const unzip = (t: TableDoc) => {
  const files = unzipSync(xlsxWorkbook([tableSheet(t, rows, gates)]))
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]))
}

describe('xlsx export', () => {
  it('has the parts a workbook needs, a frozen header row and column widths', () => {
    const f = unzip(table())
    for (const part of [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ])
      expect(f[part], part).toBeDefined()
    expect(f['xl/workbook.xml']).toContain(
      '<sheet name="Counts_ T cells" sheetId="1" r:id="rId1"/>',
    )
    const s = f['xl/worksheets/sheet1.xml'] as string
    expect(s).toContain(
      '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
    )
    expect(s).toMatch(/<col min="1" max="1" width="\d+" customWidth="1"\/>/)
    expect(s).toContain(
      '<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">Sample</t></is></c>',
    )
    expect(s).toContain('<t xml:space="preserve">S1 &amp; &lt;x&gt;</t>')
  })

  it('writes numbers as numeric cells: full precision with the on-screen decimals on Auto', () => {
    const f = unzip(table())
    const s = f['xl/worksheets/sheet1.xml'] as string
    const styles = f['xl/styles.xml'] as string
    const fmt = (ref: string) => {
      const m = new RegExp(`<c r="${ref}" s="(\\d+)"><v>([^<]+)</v></c>`).exec(s)
      expect(m, ref).not.toBeNull()
      const xf = [...styles.matchAll(/<xf numFmtId="(\d+)"[^>]*xfId="0"[^>]*\/>/g)][Number(m?.[1])]
      const code = new RegExp(`<numFmt numFmtId="${xf?.[1]}" formatCode="([^"]+)"/>`).exec(styles)
      return { v: Number(m?.[2]), code: code?.[1] }
    }
    expect(fmt('B2')).toEqual({ v: 12345, code: '#,##0' })
    expect(fmt('C2')).toEqual({ v: 71.523456, code: '0.00' })
    // 1234.5678 shows as 1235 on screen: the cell keeps the value, the format rounds
    expect(fmt('D2')).toEqual({ v: 1234.5678, code: '0' })
    // a keyword column is text
    expect(s).toContain('<c r="E2" t="inlineStr"><is><t xml:space="preserve">10</t></is></c>')
  })

  it('rounds to the Decimals setting when one is chosen', () => {
    const s = unzip(table(1))['xl/worksheets/sheet1.xml'] as string
    expect(s).toMatch(/<c r="C2" s="\d+"><v>71.5<\/v><\/c>/)
    expect(s).toMatch(/<c r="D2" s="\d+"><v>1234.6<\/v><\/c>/)
  })

  it('leaves cells without a value empty, with the reason as a comment', () => {
    const f = unzip(table())
    const s = f['xl/worksheets/sheet1.xml'] as string
    expect(s).toContain(
      '<row r="3"><c r="A3" t="inlineStr"><is><t xml:space="preserve">S2</t></is></c></row>',
    )
    expect(s).toContain('<legacyDrawing r:id="rId2"/>')
    const c = f['xl/comments1.xml'] as string
    expect(c).toContain(
      '<comment ref="B3" authorId="0"><text><r><t xml:space="preserve">Not computed: the file is missing</t></r></text></comment>',
    )
    expect(c).toContain('<comment ref="C3"')
    expect(c).toContain('This group has no population /Cells')
    expect(f['xl/drawings/vmlDrawing1.vml']).toContain('<x:Row>2</x:Row><x:Column>1</x:Column>')
    expect(f['xl/worksheets/_rels/sheet1.xml.rels']).toContain('Target="../comments1.xml"')
    expect(f['[Content_Types].xml']).toContain('PartName="/xl/comments1.xml"')
  })

  it('names columns and sheets as Excel allows', () => {
    expect([0, 25, 26, 701, 702].map(colName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA'])
    expect(sheetNames(['a/b', 'A/B', '', 'x'.repeat(40)])).toEqual([
      'a_b',
      'A_B(2)',
      'Sheet',
      'x'.repeat(31),
    ])
  })
})
