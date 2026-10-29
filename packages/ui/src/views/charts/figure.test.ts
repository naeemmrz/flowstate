import type { ChartDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  type ChartData,
  type ChartSeries,
  figureOf,
  renderChartSvg,
  strokeColor,
} from '../../export/charts'
import { normalizeSeries } from './data'

const spec = (over: Partial<ChartDoc> = {}): ChartDoc => ({
  id: 'c',
  name: 'C',
  tableId: 't',
  columnIds: ['x'],
  kind: 'box',
  groupBy: 'kw:Condition',
  stats: true,
  ...over,
})

const pts = (prefix: string, vals: number[], keys?: string[]) =>
  vals.map((value, i) => ({
    id: `${prefix}${i}`,
    label: `${prefix}${i}`,
    value,
    ...(keys ? { pair: keys[i] as string } : {}),
  }))

const series = (over: Partial<ChartSeries> = {}): ChartSeries => ({
  id: 'x',
  title: 'CD25+ · % of parent',
  label: 'CD25+ (% of parent)',
  unitText: '% of parent',
  unit: '%',
  groups: [
    {
      key: 'Ctrl',
      name: 'Ctrl',
      color: '#0072B2',
      points: pts('c', [10, 12, 11, 13], ['D1', 'D2', 'D3', 'D4']),
    },
    {
      key: 'Stim',
      name: 'Stim',
      color: '#D55E00',
      points: pts('s', [20, 24, 22, 27], ['D1', 'D2', 'D3', 'D4']),
    },
  ],
  ...over,
})
const data = (s: ChartSeries = series()): ChartData => ({ series: [s] })

describe('figure size and fonts', () => {
  it('defaults to 90 x 60 mm, 8 pt, in mm with a pt viewBox', () => {
    const f = figureOf({})
    expect([f.widthMm, f.heightMm, f.fontPt]).toEqual([90, 60, 8])
    const svg = renderChartSvg(spec(), data())
    expect(svg).toContain('width="90mm" height="60mm"')
    expect(svg).toContain(`viewBox="0 0 ${f.width} ${f.height}"`)
    expect(svg).toContain('font-size="8"')
  })
  it('does not depend on anything but the chart: the same call gives the same bytes', () => {
    expect(renderChartSvg(spec(), data())).toBe(renderChartSvg(spec(), data()))
  })
  it('text and marks scale with the base font size, the size with the mm settings', () => {
    const big = renderChartSvg(spec({ fontPt: 12, widthMm: 180, heightMm: 90 }), data())
    expect(big).toContain('width="180mm" height="90mm"')
    expect(big).toContain('font-size="12"')
    expect(big).not.toContain('font-size="8"')
  })
  it('a layout item box keeps the chart font size', () => {
    const svg = renderChartSvg(spec({ fontPt: 9 }), data(), { width: 300, height: 200 })
    expect(svg).toContain('viewBox="0 0 300 200"')
    expect(svg).toContain('font-size="9"')
  })
  it('no NaN anywhere', () => {
    expect(renderChartSvg(spec(), data())).not.toContain('NaN')
  })
})

describe('brackets', () => {
  const text = (svg: string) =>
    [...svg.matchAll(/data-testid="chart-bracket"[^>]*>.*?<text[^>]*>([^<]*)<\/text>/g)].map(
      (m) => m[1],
    )
  it('stars by default, numeric p on request, both', () => {
    expect(text(renderChartSvg(spec(), data()))[0]).toMatch(/^\*+$/)
    expect(text(renderChartSvg(spec({ bracketText: 'p' }), data()))[0]).toMatch(/^p [=<] /)
    expect(text(renderChartSvg(spec({ bracketText: 'both' }), data()))[0]).toMatch(/^\*+ p [=<] /)
  })
  const three = series({
    groups: [
      { key: 'A', name: 'A', color: '#000', points: pts('a', [1, 2, 3, 4]) },
      { key: 'B', name: 'B', color: '#111', points: pts('b', [1.1, 2.1, 3.1, 4.1]) },
      { key: 'C', name: 'C', color: '#222', points: pts('c', [9, 10, 11, 12]) },
    ],
  })
  it('hide ns and a chosen list of pairs', () => {
    const all = renderChartSvg(spec(), data(three))
    expect(all.match(/chart-bracket/g)?.length).toBe(3)
    const hid = renderChartSvg(spec({ hideNs: true }), data(three))
    expect(hid.match(/chart-bracket/g)?.length).toBe(2)
    const some = renderChartSvg(spec({ pairsShown: ['A|C'] }), data(three))
    expect(some.match(/chart-bracket/g)?.length).toBe(1)
  })
  it('more than 10 groups: only significant brackets, with a note', () => {
    const many = series({
      groups: Array.from({ length: 11 }, (_, i) => ({
        key: `G${i}`,
        name: `G${i}`,
        color: '#000',
        points: pts(`g${i}`, i === 10 ? [50, 51, 52] : [1 + (i % 3) * 0.1, 2, 3]),
      })),
    })
    const svg = renderChartSvg(spec({ widthMm: 180 }), data(many))
    expect(svg).toContain('only the significant comparisons')
  })
})

describe('figure options', () => {
  it('gridlines off, y range, legend', () => {
    const on = renderChartSvg(spec({ stats: false }), data())
    const off = renderChartSvg(spec({ stats: false, grid: false }), data())
    expect(on).toContain('stroke-opacity="0.12"')
    expect(off).not.toContain('stroke-opacity="0.12"')
    const ranged = renderChartSvg(spec({ stats: false, yMin: 0, yMax: 40 }), data())
    expect(ranged).toContain('>40<')
    expect(renderChartSvg(spec({ stats: false, legend: true }), data())).toContain(
      'data-legend="1"',
    )
    expect(on).not.toContain('data-legend')
  })
  it('per-group marker shape and colour', () => {
    const s = series()
    s.groups[0] = {
      ...(s.groups[0] as ChartSeries['groups'][0]),
      marker: 'square',
      color: '#123456',
    }
    s.groups[1] = { ...(s.groups[1] as ChartSeries['groups'][0]), marker: 'diamond' }
    const svg = renderChartSvg(spec({ stats: false }), data(s))
    expect(svg).toContain('#123456')
    expect(svg.match(/<rect[^>]*data-point="1"/g)?.length).toBe(4)
    expect(svg.match(/<path d="M[^"]*"[^>]*data-point="1"/g)?.length).toBe(4)
  })
  it('strip with mean and SD whiskers', () => {
    const plain = renderChartSvg(spec({ kind: 'strip', stats: false }), data())
    const sd = renderChartSvg(spec({ kind: 'strip', stats: false, meanError: 'sd' }), data())
    expect(sd.length).toBeGreaterThan(plain.length)
  })
  it('violin with fewer than 4 values is drawn as a box, with a note', () => {
    const s = series({
      groups: [
        { key: 'A', name: 'A', color: '#000', points: pts('a', [1, 2]) },
        { key: 'B', name: 'B', color: '#111', points: pts('b', [1, 2, 3, 4, 5, 6]) },
      ],
    })
    const svg = renderChartSvg(spec({ kind: 'violin', stats: false }), data(s))
    expect(svg.match(/<polygon/g)?.length).toBe(1)
    expect(svg).toContain('Violin needs n ≥ 4: A drawn as a box')
  })
  it('log scale with only zeros says so instead of n=0', () => {
    const s = series({
      groups: [
        { key: 'A', name: 'A', color: '#000', points: pts('a', [0, 0, 0, 0]) },
        { key: 'B', name: 'B', color: '#111', points: pts('b', [0, 0, 0, 0]) },
      ],
    })
    const svg = renderChartSvg(spec({ log: true, stats: false }), data(s))
    expect(svg).toContain('No positive values: 8 values ≤ 0')
    expect(svg).not.toContain('n=0')
    expect(svg).toContain('n=4')
    expect(svg).not.toContain('NaN')
  })
  it('y label: custom text, else the default of the column', () => {
    expect(renderChartSvg(spec({ stats: false }), data())).toContain('CD25+ (% of parent)')
    expect(renderChartSvg(spec({ stats: false, yLabel: 'Treg (%)' }), data())).toContain('Treg (%)')
  })
})

describe('notes in the figure', () => {
  it('the pairing error and the samples without a value', () => {
    const s = series({
      missing: [{ id: 'm', label: 'ctrl_d3', reason: 'no value' }],
      groups: [
        {
          key: 'Ctrl',
          name: 'Ctrl',
          color: '#000',
          points: pts('c', [1, 2, 3, 4], ['D1', 'D2', 'D3', 'D4']),
        },
        {
          key: 'Stim',
          name: 'Stim',
          color: '#111',
          points: pts('s', [2, 3, 4, 5, 6, 9], ['D1', 'D1', 'D2', 'D3', 'D4', 'd5']),
        },
      ],
    })
    const svg = renderChartSvg(spec({ pairBy: 'kw:Donor' }), data(s))
    expect(svg).toContain(
      'Pairing by Donor is not one-to-one: D1 has 2 Stim samples; d5 has no Ctrl',
    )
    expect(svg).toContain('1 sample has no value (ctrl_d3)')
    expect(svg).not.toContain('chart-bracket')
  })
  it('a group with one sample is left out with a note, no n/a bracket', () => {
    const s = series({
      groups: [
        { key: 'A', name: 'A', color: '#000', points: pts('a', [1, 2, 3]) },
        { key: 'B', name: 'B', color: '#111', points: pts('b', [4, 5, 6]) },
        { key: 'C', name: 'C', color: '#222', points: pts('c', [9]) },
      ],
    })
    const svg = renderChartSvg(spec(), data(s))
    expect(svg).toContain('C has n = 1: left out of the tests')
    expect(svg).not.toContain('n/a')
  })
})

describe('paired kind', () => {
  it('joins the dots of a pair key across the groups', () => {
    const svg = renderChartSvg(spec({ kind: 'paired', pairBy: 'kw:Donor' }), data())
    expect(svg.match(/data-pair-line=/g)?.length).toBe(4)
    expect(svg.match(/data-point="1"/g)?.length).toBe(8)
    expect(svg).toContain('chart-bracket')
  })
  it('a key naming two samples is not joined; averaging joins the means', () => {
    const s = series({
      groups: [
        {
          key: 'A',
          name: 'A',
          color: '#000',
          points: pts('a', [1, 2, 3, 4], ['D1', 'D1', 'D2', 'D3']),
        },
        { key: 'B', name: 'B', color: '#111', points: pts('b', [2, 3, 4], ['D1', 'D2', 'D3']) },
      ],
    })
    const strict = renderChartSvg(
      spec({ kind: 'paired', pairBy: 'kw:Donor', stats: false }),
      data(s),
    )
    expect(strict.match(/data-pair-line=/g)?.length).toBe(2)
    expect(strict).toContain('not one-to-one')
    const avg = renderChartSvg(
      spec({ kind: 'paired', pairBy: 'kw:Donor', pairAverage: true, stats: false }),
      data(s),
    )
    expect(avg.match(/data-pair-line=/g)?.length).toBe(3)
    expect(avg).not.toContain('not one-to-one')
  })
})

describe('several columns', () => {
  const two = (): ChartData => ({
    series: [
      series(),
      { ...series(), id: 'y', title: 'CD69 · % of parent', label: 'CD69 (% of parent)' },
    ],
  })
  it('one panel per column by default, grouped on one axis with a legend on request', () => {
    const panels = renderChartSvg(
      spec({ stats: false, columnIds: ['x', 'y'], widthMm: 180 }),
      two(),
    )
    expect(panels.match(/data-testid="chart-ylabel"/g)?.length).toBe(2)
    const grouped = renderChartSvg(
      spec({ stats: false, columnIds: ['x', 'y'], layout: 'grouped', widthMm: 180 }),
      two(),
    )
    expect(grouped.match(/data-testid="chart-ylabel"/g)?.length).toBe(1)
    expect(grouped.match(/data-series=/g)?.length).toBe(4)
    expect(grouped).toContain('data-legend="1"')
    expect(grouped).toContain('% of parent')
  })
})

describe('normalise to a group', () => {
  it('fold change and difference, clearly labelled', () => {
    const fold = normalizeSeries(series(), { to: 'Ctrl', mode: 'fold' })
    expect((fold.groups[0]?.points ?? []).map((p) => p.value)).toEqual(
      [10, 12, 11, 13].map((v) => v / 11.5),
    )
    expect(fold.label).toContain('fold of Ctrl')
    expect(fold.unit).toBe('')
    const diff = normalizeSeries(series(), { to: 'Ctrl', mode: 'diff' })
    expect(diff.groups[1]?.points[0]?.value).toBeCloseTo(8.5)
    expect(diff.label).toContain('difference from Ctrl')
    expect(diff.unit).toBe('%')
    const svg = renderChartSvg(spec({ stats: false }), data(fold))
    expect(svg).toContain('fold of Ctrl')
  })
})

describe('stroke colours keep 3:1 against white', () => {
  it('darkens pale colours only', () => {
    expect(strokeColor('#000000')).toBe('#000000')
    for (const c of ['#56B4E9', '#F0E442', '#E69F00'])
      expect(strokeColor(c)).not.toBe(c.toLowerCase())
    expect(strokeColor('currentColor')).toBe('currentColor')
  })
})

describe('long text is never truncated', () => {
  const long = 'B cells · Median · pBtk(Er166)Dd'
  const textOf = (svg: string, id: string) =>
    [...svg.matchAll(new RegExp(`<text data-testid="${id}"[^>]*>(.*?)</text>`, 'g'))].map((m) =>
      (m[1] ?? '').replace(/<title>.*?<\/title>/g, '').replace(/<[^>]+>/g, ' '),
    )
  it('wraps the axis title of every panel and keeps all its words', () => {
    const three: ChartData = {
      series: ['x', 'y', 'z'].map((id) => series({ id, title: long, label: long })),
    }
    const svg = renderChartSvg(spec({ stats: false, columnIds: ['x', 'y', 'z'] }), three)
    expect(svg).not.toContain('…')
    const titles = textOf(svg, 'chart-ylabel')
    expect(titles).toHaveLength(3)
    for (const t of titles) expect(t.replace(/\s+/g, ' ')).toContain('pBtk(Er166)Dd')
    expect(svg).toContain('<tspan x="0" y=')
  })
  it('a custom y label of a single panel is drawn in full', () => {
    const svg = renderChartSvg(spec({ stats: false, yLabel: 'My custom label' }), data())
    expect(textOf(svg, 'chart-ylabel').join('')).toContain('My custom')
    expect(svg).not.toContain('…')
  })
  it('rotated group names shrink instead of being cut', () => {
    const g = series().groups.map((x, i) => ({
      ...x,
      name: `${x.name} a very long group name number ${i} that goes on and on`,
    }))
    const svg = renderChartSvg(spec({ stats: false }), data(series({ groups: g })))
    expect(svg).not.toContain('…')
    expect(svg).toContain('number 1 that goes on and on')
  })
})
