import { DEFAULT_GROUP_ID, type LayoutItem, newLayout } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { pageForSample, samplesWithoutPage } from './items'

const samples = { a: {}, b: {}, c: {}, d: {} }
const dim = { param: 'FSC-A', transform: { type: 'linear' as const } }

const items: LayoutItem[] = [
  {
    id: 'plot',
    kind: 'plot',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    sample: null,
    population: 'g1',
    x_dim: dim,
    y_dim: dim,
    plotKind: 'dot',
    xRange: null,
    yRange: null,
    title: null,
  },
  {
    id: 'bound',
    kind: 'label',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    sample: 'a',
    population: 'g1',
    fontSize: 9,
  },
  {
    id: 'ov',
    kind: 'overlay',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    x_dim: dim,
    xRange: null,
    title: null,
    series: [
      { sample: 'a', population: null, color: '#000', label: null },
      { sample: 'd', population: null, color: '#111', label: null },
    ],
  },
  {
    id: 'txt',
    kind: 'text',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    text: '{sample}',
    fontSize: 9,
    bold: false,
    color: '#000',
    align: 'left',
  },
]

describe('apply a page to all samples', () => {
  it('lists the group samples without a page of their own', () => {
    const l = newLayout('l', 'F', DEFAULT_GROUP_ID)
    l.pages = [
      { id: 'p1', items: [] },
      { id: 'p2', items: [], sample: 'c' },
      { id: 'p3', items: [], sample: 'gone' },
    ]
    const ids = ['a', 'b', 'c', 'd']
    // A repeating page shows the iterated sample; c already has a page.
    expect(samplesWithoutPage(l, 'p1', ids, 'b', samples)).toEqual(['a', 'd'])
    // From the pinned page: everything but c.
    expect(samplesWithoutPage(l, 'p2', ids, 'b', samples)).toEqual(['a', 'b', 'd'])
    expect(samplesWithoutPage(l, 'missing', ids, 'b', samples)).toEqual([])
  })

  it('copies the page for a sample, re-binding items that showed the source sample', () => {
    const copy = pageForSample({ id: 'p1', items }, 'a', 'b')
    expect(copy.id).not.toBe('p1')
    expect(copy.sample).toBe('b')
    expect(copy.items.map((i) => i.kind)).toEqual(['plot', 'label', 'overlay', 'text'])
    expect(new Set(copy.items.map((i) => i.id)).size).toBe(4)
    expect(copy.items.some((i) => items.some((j) => j.id === i.id))).toBe(false)
    const [plot, label, ov, txt] = copy.items
    // Following the page's sample stays that way; same population and axes.
    expect(plot).toMatchObject({ kind: 'plot', sample: null, population: 'g1', x_dim: dim })
    expect(label).toMatchObject({ sample: 'b', population: 'g1' })
    expect(ov?.kind === 'overlay' && ov.series.map((s) => s.sample)).toEqual(['b', 'd'])
    expect(txt).toMatchObject({ text: '{sample}' })
    // The source items are untouched.
    expect(items[1]).toMatchObject({ sample: 'a' })
  })
})
