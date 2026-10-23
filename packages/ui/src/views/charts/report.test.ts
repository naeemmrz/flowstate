import type { ChartDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import type { ChartData } from '../../export/charts'
import { statsReport, statsTsv } from './data'

const chart = (over: Partial<ChartDoc> = {}): ChartDoc => ({
  id: 'c',
  name: 'C',
  tableId: 't',
  columnIds: ['x'],
  kind: 'box',
  groupBy: 'kw:Condition',
  stats: true,
  ...over,
})
const pts = (p: string, v: number[]) =>
  v.map((value, i) => ({ id: `${p}${i}`, label: `${p}${i}`, value }))
const two: ChartData = {
  series: [
    {
      id: 'x',
      title: 'CD25+ · % of parent',
      unit: '%',
      groups: [
        { key: 'A', name: 'Ctrl', color: '#000', points: pts('a', [10.1, 12.2, 11.3, 13.4, 9.9]) },
        { key: 'B', name: 'Stim', color: '#111', points: pts('b', [20.5, 24.1, 22.7, 27.3, 21.2]) },
      ],
    },
  ],
}

describe('statistics table', () => {
  it('shows p at display precision, the copy at full precision with df, CI and effect size', () => {
    const rep = statsReport(chart(), two)
    const welch = rep.rows.find((r) => r.test.startsWith('Welch'))
    expect(welch?.test).toBe('Welch t-test (two-sided)')
    expect(welch?.df).toMatch(/^\d+(\.\d+)?$/)
    expect(welch?.ci).toMatch(/ to /)
    expect(welch?.effect).toMatch(/^g = /)
    const mw = rep.rows.find((r) => r.test.startsWith('Mann'))
    expect(mw?.test).toBe('Mann-Whitney U (exact), two-sided')
    expect(mw?.effect).toMatch(/^r = /)
    const lines = statsTsv(rep.rows).trim().split('\n')
    expect(lines[0]).toBe(
      'series\tcomparison\tn_a\tn_b\ttest\tstatistic\tdf\tp\tadjusted_p\tadjustment\tdifference\tci95_low\tci95_high\tci_method\teffect_size\teffect_name\tnote',
    )
    const cells = (lines[1] as string).split('\t')
    // p and adjusted p: 6 significant digits, and equal to each other for two groups
    expect(cells[7]).toMatch(/^[0-9.]+(e-[0-9]+)?$/)
    expect(cells[7]?.replace(/[^0-9]/g, '').length).toBeGreaterThan(5)
    expect(cells[8]).toBe(cells[7])
    expect(cells[9]).toBe('none')
    expect(cells[13]).toBe('t')
    expect(cells[15]).toBe('Hedges g')
  })

  it('adjusted p is printed for every pairwise row (also when equal to p)', () => {
    const three: ChartData = {
      series: [
        {
          ...(two.series[0] as ChartData['series'][0]),
          groups: [
            ...(two.series[0]?.groups ?? []),
            {
              key: 'C',
              name: 'Drug',
              color: '#222',
              points: pts('c', [20.6, 24.0, 22.8, 27.2, 21.3]),
            },
          ],
        },
      ],
    }
    const rep = statsReport(chart(), three)
    const pairwise = rep.rows.filter((r) => r.comparison !== 'All groups')
    expect(pairwise).toHaveLength(3)
    for (const r of pairwise) expect(r.adjusted).not.toBe('')
    // omnibus has no adjusted p and carries eta-squared
    expect(rep.rows[0]?.effect).toMatch(/η² = /)
  })
})
