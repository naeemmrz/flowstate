import type { ChartDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { type ChartData, renderChartSvg } from '../../export/charts'
import { chartGroupOrder, chartGroups, orderedGroups } from './data'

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

describe('group order survives renames', () => {
  const doc = (name: string) => ({
    rows: [
      { sample: { id: 's1', groupId: 'g-ctrl', keywords: {}, tags: {} } },
      { sample: { id: 's2', groupId: 'g-stim', keywords: {}, tags: {} } },
    ] as never[],
    groupName: (id: string) => (id === 'g-stim' ? name : 'Ctrl'),
  })
  it('a group is ordered by its id, so renaming it keeps its place', () => {
    const chart = { groupBy: 'group', groupOrder: ['g-stim', 'g-ctrl'] }
    const before = doc('Stim')
    expect(orderedGroups(chart, before.rows, before.groupName).map((g) => g.name)).toEqual([
      'Stim',
      'Ctrl',
    ])
    const after = doc('Treated')
    expect(orderedGroups(chart, after.rows, after.groupName).map((g) => g.name)).toEqual([
      'Treated',
      'Ctrl',
    ])
    expect(chartGroups(chart, after.rows, after.groupName).map((g) => g.key)).toEqual([
      'g-ctrl',
      'g-stim',
    ])
  })
  it('an order saved by name (older files) still applies', () => {
    const chart = { groupBy: 'group', groupOrder: ['Stim', 'Ctrl'] }
    const d = doc('Stim')
    expect(orderedGroups(chart, d.rows, d.groupName).map((g) => g.name)).toEqual(['Stim', 'Ctrl'])
  })
  it('keyword values are their own keys', () => {
    const rows = [
      { sample: { id: 's1', groupId: 'g', keywords: { Condition: 'Ctrl' }, tags: {} } },
      { sample: { id: 's2', groupId: 'g', keywords: { Condition: 'Drug' }, tags: {} } },
    ] as never[]
    const chart = { groupBy: 'kw:Condition', groupOrder: ['Drug'] }
    expect(orderedGroups(chart, rows, () => 'g').map((g) => g.key)).toEqual(['Drug', 'Ctrl'])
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
            key: 'A',
            name: 'A',
            color: '#000',
            points: [
              { id: '1', label: 's1', value: 0 },
              { id: '2', label: 's2', value: 10 },
              { id: '3', label: 's3', value: 100 },
            ],
          },
          { key: 'B', name: 'B', color: '#111', points: [{ id: '4', label: 's4', value: -3 }] },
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
          groups: [
            { key: 'A', name: 'A', color: '#000', points: [{ id: '2', label: 's2', value: 10 }] },
          ],
        },
      ],
    }
    const svg = renderChartSvg(chart, only, { width: 400, height: 300 })
    expect(svg).not.toContain('data-floor')
    expect(svg).not.toContain('shown at the floor')
  })
})
