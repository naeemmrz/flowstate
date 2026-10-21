import {
  DEFAULT_GROUP_ID,
  type LayoutItem,
  newLayout,
  newWorkspace,
  reduce,
} from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  fitTextItems,
  pageForSample,
  pageInsertIndex,
  plotItemFor,
  plotTileSize,
  samplesWithoutPage,
} from './items'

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
    // An overlay comparing samples keeps its samples (labels stay true).
    expect(ov?.kind === 'overlay' && ov.series.map((s) => s.sample)).toEqual(['a', 'd'])
    expect(txt).toMatchObject({ text: '{sample}' })
    // An overlay of one sample's populations moves with the page.
    const one = pageForSample(
      {
        id: 'p',
        items: [
          {
            ...(items[2] as LayoutItem & { kind: 'overlay' }),
            series: [
              { sample: 'a', population: null, color: '#000', label: null },
              { sample: null, population: 'g1', color: '#111', label: null },
            ],
          },
        ],
      },
      'a',
      'b',
    )
    const [o1] = one.items
    expect(o1?.kind === 'overlay' && o1.series.map((s) => s.sample)).toEqual(['b', null])
    // The source items are untouched.
    expect(items[1]).toMatchObject({ sample: 'a' })
  })
})

describe('pages for other samples', () => {
  it('inserts a new pinned page after the pages of earlier samples', () => {
    const l = newLayout('l', 'F', DEFAULT_GROUP_ID)
    l.pages = [
      { id: 'p1', items: [], sample: 'a' },
      { id: 'p2', items: [], sample: 'c' },
      { id: 'p3', items: [] },
    ]
    const ids = ['a', 'b', 'c', 'd']
    expect(pageInsertIndex(l, 'b', ids, 0)).toBe(1)
    expect(pageInsertIndex(l, 'd', ids, 0)).toBe(2)
    // No earlier sample has a page: right after the current page.
    expect(pageInsertIndex(l, 'a', ids, 2)).toBe(3)
  })
})

describe('text items grow to fit', () => {
  it('raises the height of wrapped text, using the longest sample name for {sample}', () => {
    const doc = newWorkspace()
    for (const [id, name] of [
      ['s1', 'a'],
      ['s2', 'a_very_long_sample_name_for_the_title_line_that_wraps'],
    ])
      reduce(doc, {
        type: 'addSample',
        sample: {
          id,
          name,
          groupId: DEFAULT_GROUP_ID,
          params: [],
          keywords: {},
          tags: {},
        } as never,
      })
    const text = {
      ...(items[3] as LayoutItem),
      w: 120,
      h: 20,
      text: 'Donor {sample}',
    } as LayoutItem
    const [fitted] = fitTextItems([text], doc, { groupId: DEFAULT_GROUP_ID, name: 'L' })
    expect(fitted?.h).toBeGreaterThan(20)
    // Never shrinks, and leaves the array alone when everything fits.
    const tall = { ...text, h: 400 }
    const same = [tall]
    expect(fitTextItems(same, doc, { groupId: DEFAULT_GROUP_ID, name: 'L' })).toBe(same)
  })
})

describe('plots of dropped populations', () => {
  it('a leaf population is shown on the axes it was gated on', () => {
    const doc = newWorkspace()
    const p = (name: string, index: number) => ({
      index,
      name,
      stain: null,
      range: 262144,
      kind: 'fluor' as const,
    })
    const sample = {
      id: 's',
      name: 's',
      groupId: DEFAULT_GROUP_ID,
      params: [p('FSC-A', 1), p('SSC-A', 2), p('CD3', 3), p('CD4', 4)],
      keywords: {},
      tags: {},
      transforms: {},
    } as never
    reduce(doc, { type: 'addSample', sample })
    const d = (param: string) => ({ param, transform: { type: 'linear' as const } })
    reduce(doc, {
      type: 'addGate',
      groupId: DEFAULT_GROUP_ID,
      gate: {
        id: 'cd4',
        name: 'CD4',
        parent: null,
        dims: [d('CD3'), d('CD4')],
        shape: { kind: 'rect', x: [0, 1], y: [0, 1] },
      },
    })
    const it = plotItemFor(doc, doc.samples.s as never, 'cd4', { x: 0, y: 0 })
    expect(it.x_dim.param).toBe('CD3')
    expect(it.y_dim?.param).toBe('CD4')
  })
})

describe('plot size', () => {
  it('the first plot on a page is about 40% of the page wide; later ones are tiles', () => {
    const page = { width: 842, height: 595 }
    const first = plotTileSize(page, [])
    expect(first.w).toBe(Math.round(842 * 0.4))
    expect(first.h).toBeLessThanOrEqual(595 - 120)
    expect(plotTileSize(page, items).w).toBe(220)
  })
})
