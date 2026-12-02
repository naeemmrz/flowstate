import type { ChartDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { type ChartData, renderChartSvg } from '../../export/charts'
import { chartGroupOrder, chartGroups, followValues, groupByKeywords, orderedGroups } from './data'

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

describe('an edited keyword value keeps its place', () => {
  const rows = (values: string[]) =>
    values.map((v, i) => ({
      sample: { id: `s${i}`, groupId: 'g', keywords: { Condition: v }, tags: {} },
    })) as never[]
  const name = (id: string) => id
  const base = {
    groupBy: 'kw:Condition',
    groupOrder: ['Stim', 'Ctrl'],
    groupSamples: { Stim: ['s2', 's3'], Ctrl: ['s0', 's1'] },
  }
  it('Stim edited to Treated on the same samples: Treated is first', () => {
    const r = rows(['Ctrl', 'Ctrl', 'Treated', 'Treated'])
    const change = followValues(base, r, name)
    expect(change?.groupOrder).toEqual(['Treated', 'Ctrl'])
    expect(change?.groupSamples?.Treated).toEqual(['s2', 's3'])
    expect(orderedGroups({ ...base, ...change }, r, name).map((g) => g.name)).toEqual([
      'Treated',
      'Ctrl',
    ])
  })
  it('carries colours, control, normalisation and shown pairs along', () => {
    const r = rows(['Ctrl', 'Ctrl', 'Treated', 'Treated'])
    const change = followValues(
      {
        ...base,
        groupStyle: { Stim: { color: '#ff0000' } },
        control: 'Stim',
        normalize: { to: 'Stim', mode: 'fold' },
        pairsShown: ['Stim|Ctrl', 'Ctrl|Stim'],
      },
      r,
      name,
    )
    expect(change?.groupStyle).toEqual({ Treated: { color: '#ff0000' } })
    expect(change?.control).toBe('Treated')
    expect(change?.normalize?.to).toBe('Treated')
    expect(change?.pairsShown).toEqual(['Treated|Ctrl', 'Ctrl|Treated'])
  })
  it('does nothing while every value still exists, or when the new value holds other samples', () => {
    expect(followValues(base, rows(['Ctrl', 'Ctrl', 'Stim', 'Stim']), name)).toBeNull()
    // Stim is gone, but the new value is on other samples than Stim's
    const other = { ...base, groupSamples: { Stim: ['s9'], Ctrl: ['s0', 's1'] } }
    expect(followValues(other, rows(['Ctrl', 'Ctrl', 'Treated', 'Treated']), name)).toBeNull()
  })
  it('one edited sample (the old value stays) is a new group, not a rename', () => {
    expect(followValues(base, rows(['Ctrl', 'Ctrl', 'Stim', 'Treated']), name)).toBeNull()
  })
  it('without a sample record, one vanished and one new value are the same group', () => {
    const old = { groupBy: 'kw:Condition', groupOrder: ['Stim', 'Ctrl'] }
    const change = followValues(old, rows(['Ctrl', 'Treated']), name)
    expect(change?.groupOrder).toEqual(['Treated', 'Ctrl'])
  })
  it('groups by group id never need it', () => {
    expect(followValues({ groupBy: 'group', groupOrder: ['a'] }, rows(['x']), name)).toBeNull()
  })
})

describe('group by keywords', () => {
  const kw = (o: Record<string, string>) => ({ keywords: o })
  const samples = [
    kw({
      $FIL: 'a.fcs',
      $DATE: '1-JAN',
      $CYT: 'Fortessa',
      $BEGINDATA: '1',
      $P1B: '32',
      LASER1DELAY: '1',
      Condition: 'Stim',
      'TUBE NAME': 'A1',
      GUID: 'x1',
    }),
    kw({
      $FIL: 'b.fcs',
      $DATE: '2-JAN',
      $CYT: 'Fortessa',
      $BEGINDATA: '9',
      $P1B: '32',
      LASER1DELAY: '2',
      Condition: 'Ctrl',
      'TUBE NAME': 'A2',
      GUID: 'x2',
    }),
  ]
  const keys = [
    '$FIL',
    '$DATE',
    '$CYT',
    '$BEGINDATA',
    '$P1B',
    'LASER1DELAY',
    'Condition',
    'TUBE NAME',
    'GUID',
  ]
  it('offers the samples\u2019 own keywords, then the well-known ones; system keywords only in the full list', () => {
    const r = groupByKeywords(samples, keys)
    expect(r.short).toEqual(['Condition', 'TUBE NAME', '$DATE', '$CYT'])
    expect(r.more).toEqual(['$FIL', '$BEGINDATA', '$P1B', 'LASER1DELAY', 'GUID'])
  })
})
