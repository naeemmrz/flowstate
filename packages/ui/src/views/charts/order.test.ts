import type { ChartDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { type ChartData, renderChartSvg } from '../../export/charts'
import { chartGroupOrder } from './data'

describe('chart group order', () => {
  it('follows the manual order, unknown groups go last in their given order', () => {
    const names = ['Ctrl', 'Drug', 'Vehicle', 'Zeta']
    expect(chartGroupOrder({}, names)).toEqual(names)
    expect(chartGroupOrder({ groupOrder: ['Vehicle', 'Ctrl'] }, names)).toEqual([
      'Vehicle',
      'Ctrl',
      'Drug',
      'Zeta',
    ])
    // names no longer present are ignored
    expect(chartGroupOrder({ groupOrder: ['Gone', 'Zeta'] }, names)).toEqual([
      'Zeta',
      'Ctrl',
      'Drug',
      'Vehicle',
    ])
  })
})

describe('log axis', () => {
  const chart: ChartDoc = {
    id: 'c',
    name: 'C',
    tableId: 't',
    columnIds: ['x'],
    kind: 'strip',
    groupBy: 'group',
    log: true,
  }
  const data: ChartData = {
    series: [
      {
        id: 'x',
        title: 'Count',
        unit: 'events',
        groups: [
          {
            name: 'A',
            color: '#000',
            points: [
              { id: '1', label: 's1', value: 0 },
              { id: '2', label: 's2', value: 10 },
              { id: '3', label: 's3', value: 100 },
            ],
          },
          { name: 'B', color: '#111', points: [{ id: '4', label: 's4', value: -3 }] },
        ],
      },
    ],
  }
  it('draws values at or below 0 as hollow markers at the floor with a count note', () => {
    const svg = renderChartSvg(chart, data, { width: 400, height: 300 })
    expect(svg.match(/data-floor="1"/g)?.length).toBe(2)
    expect(svg).toContain('2 values ≤ 0 shown at the floor')
    expect(svg.match(/data-point="1"/g)?.length).toBe(2)
    expect(svg).not.toContain('NaN')
  })
  it('has no note when every value is positive', () => {
    const only = {
      series: [
        {
          ...(data.series[0] as ChartData['series'][0]),
          groups: [{ name: 'A', color: '#000', points: [{ id: '2', label: 's2', value: 10 }] }],
        },
      ],
    }
    const svg = renderChartSvg(chart, only, { width: 400, height: 300 })
    expect(svg).not.toContain('data-floor')
    expect(svg).not.toContain('shown at the floor')
  })
})
