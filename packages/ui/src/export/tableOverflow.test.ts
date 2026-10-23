import { DEFAULT_LAYOUT_STYLE } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { tableHeightFor, tableSvg } from './tile'

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `Pop ${i + 1}`, cells: ['1', '2%'] }))
const draw = (n: number, h: number) =>
  tableSvg({
    w: 320,
    h,
    style: DEFAULT_LAYOUT_STYLE,
    fontSize: 8,
    columns: ['Count', '% of parent'],
    rows: rows(n),
  })

describe('layout table overflow', () => {
  it('draws every row when the box is tall enough', () => {
    const svg = draw(12, tableHeightFor(12, 8))
    expect(svg).toContain('Pop 12')
    expect(svg).not.toContain('not shown')
  })
  it('says how many rows are left out on the last line, and keeps the rows before it', () => {
    const svg = draw(12, 152)
    expect(svg).toContain('+2 rows not shown')
    expect(svg).toContain('Pop 10<')
    expect(svg).not.toContain('Pop 11<')
  })
})
