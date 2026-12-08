import {
  DEFAULT_GROUP_ID,
  type LayoutItem,
  newLayout,
  newWorkspace,
  reduce,
} from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { cropSheet } from '../../export/crop'
import { freeSlot } from './geometry'
import {
  fitTextItems,
  focusAfterRemoval,
  itemsFromTemplate,
  pageForSample,
  pageInsertIndex,
  plotItemFor,
  plotTileSize,
  samplesWithoutPage,
  tableItemFor,
  tidyItems,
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

describe('placement and grid', () => {
  const page = { width: 842, height: 595 }
  const tile = (id: string, x = 0, y = 0): LayoutItem =>
    ({
      id,
      kind: 'plot',
      x,
      y,
      w: 220,
      h: 200,
      sample: null,
      population: null,
      x_dim: dim,
      y_dim: dim,
      plotKind: 'dot',
      xRange: null,
      yRange: null,
      title: null,
    }) as LayoutItem
  const table = (id: string, x: number, y: number): LayoutItem =>
    ({
      id,
      kind: 'table',
      x,
      y,
      w: 320,
      h: 100,
      sample: null,
      populations: [null],
      stats: ['count'],
      param: null,
      fontSize: 8,
    }) as LayoutItem
  const hit = (a: LayoutItem, b: LayoutItem) =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  const noOverlap = (xs: LayoutItem[]) =>
    xs.every((a, i) => xs.slice(i + 1).every((b) => !hit(a, b)))
  const inside = (xs: LayoutItem[]) =>
    xs.every((i) => i.x >= 0 && i.y >= 0 && i.x + i.w <= page.width && i.y + i.h <= page.height)

  it('freeSlot fills a page left to right, top to bottom, without overlap', () => {
    const placed: LayoutItem[] = []
    for (let n = 0; n < 4; n++) {
      const slot = freeSlot(placed, 220, 200, page, 36)
      expect(slot).not.toBeNull()
      placed.push(tile(`p${n}`, slot?.x, slot?.y))
    }
    expect(noOverlap(placed)).toBe(true)
    expect(inside(placed)).toBe(true)
    // first row runs left to right before the second starts
    expect(placed[0]?.y).toBe(placed[1]?.y)
    expect(placed[1]?.x).toBeGreaterThan(placed[0]?.x ?? 0)
  })

  it('tidyItems tiles plots into a non-overlapping grid and clears tables out of the way', () => {
    const stacked = [tile('a'), tile('b'), tile('c'), tile('d'), table('t', 10, 10)]
    const out = tidyItems(stacked, page)
    expect(out.map((i) => i.id)).toEqual(['a', 'b', 'c', 'd', 't'])
    expect(noOverlap(out)).toBe(true)
    expect(inside(out)).toBe(true)
    const [a, b, c] = out
    expect(a?.y).toBe(b?.y)
    expect((c?.y ?? 0) > (a?.y ?? 0) || (c?.x ?? 0) > (b?.x ?? 0)).toBe(true)
  })

  it('tidyItems keeps heading items and leaves a page without plots alone', () => {
    const head = { ...table('h', 36, 20), h: 30 }
    const out = tidyItems([head, tile('a'), tile('b')], page)
    expect(out[0]).toEqual(head)
    expect(out.slice(1).every((i) => i.y >= 62)).toBe(true)
    const only = [head]
    expect(tidyItems(only, page)).toBe(only)
  })

  it('a 2x2 grid with a table fits the page', () => {
    const out = tidyItems([tile('a'), tile('b'), tile('c'), tile('d'), table('t', 0, 0)], page)
    expect(noOverlap(out)).toBe(true)
    expect(inside(out)).toBe(true)
  })

  it('a table added to a full page gets a strip of its own', () => {
    const grid = tidyItems([tile('a'), tile('b'), tile('c'), tile('d'), tile('e')], page)
    const t = { ...table('t', 36, 500), h: 40 }
    const out = tidyItems([...grid, t], page, 36, ['t'])
    expect(noOverlap(out)).toBe(true)
    expect(inside(out)).toBe(true)
    // ... of at least a third of the page, and Tidy keeps it that way
    const placed = out.find((i) => i.id === 't') as LayoutItem
    expect(placed.h).toBeGreaterThanOrEqual(Math.round(page.height / 3))
    const again = tidyItems(out, page).find((i) => i.id === 't') as LayoutItem
    expect(again.h).toBeGreaterThanOrEqual(Math.round(page.height / 3))
  })

  it('templates scale to the page and append after existing items', () => {
    const tpl = { page: { width: 400, height: 300 }, items: [tile('x', 0, 0), tile('y', 230, 0)] }
    const replaced = itemsFromTemplate(tpl, [tile('e', 36, 36)], page, 'replace')
    expect(replaced).toHaveLength(2)
    expect(replaced[0]?.id).not.toBe('x')
    expect(replaced[1]?.x).toBe(Math.round((230 * page.width) / 400))
    const existing = [tile('e', 36, 36)]
    const appended = itemsFromTemplate({ ...tpl, page }, existing, page, 'append')
    expect(appended.every((i) => !hit(i, existing[0] as LayoutItem))).toBe(true)
  })
})

describe('crop to content', () => {
  it('crops the page to the item bounds plus a margin', () => {
    const sheet = {
      ...newLayout('l', 'L', 'g'),
      pageId: 'p',
      items: [{ id: 'a', kind: 'text', x: 100, y: 80, w: 200, h: 50 }],
    } as unknown as Parameters<typeof cropSheet>[0]
    const c = cropSheet(sheet, 10)
    expect(c.page.width).toBe(220)
    expect(c.page.height).toBe(70)
    expect(c.page.size).toBe('custom')
    expect(c.items[0]?.x).toBe(10)
    expect(c.items[0]?.y).toBe(10)
    expect(cropSheet({ ...sheet, items: [] })).toEqual({ ...sheet, items: [] })
  })
})

describe('table item', () => {
  it('starts with every gate of the group, tall enough to show them all', () => {
    const ids = Array.from({ length: 15 }, (_, i) => `g${i}`)
    const doc = {
      groups: { [DEFAULT_GROUP_ID]: { gateOrder: ids } },
    } as unknown as Parameters<typeof tableItemFor>[0]
    const t = tableItemFor(doc, { groupId: DEFAULT_GROUP_ID } as never, { x: 0, y: 0 })
    expect(t.populations).toEqual([null, ...ids])
    expect(t.h).toBeGreaterThanOrEqual(16 * 8 * 1.55)
  })
})

describe('plots across samples', () => {
  it('makes one plot per sample, each bound to its own sample and titled with its name', async () => {
    const { plotItemsForSamples, overlayItemForSamples } = await import('./items')
    const ws = newWorkspace()
    const sample = (id: string) =>
      ({
        id,
        name: id,
        groupId: DEFAULT_GROUP_ID,
        transforms: {},
        params: [{ index: 0, name: 'FSC-A', stain: null, range: 262144, kind: 'scatter' }],
      }) as never
    ws.samples = { a: sample('a'), b: sample('b') } as never
    ws.sampleOrder = ['a', 'b']
    const plots = plotItemsForSamples(ws, ['a', 'b', 'gone'], null)
    expect(plots.map((p) => p.sample)).toEqual(['a', 'b'])
    expect(plots.every((p) => p.title === null)).toBe(true)
    expect(new Set(plots.map((p) => p.id)).size).toBe(2)
    const ov = overlayItemForSamples(ws, ['a', 'b'], null)
    expect(ov?.series.map((s) => s.sample)).toEqual(['a', 'b'])
    expect(new Set(ov?.series.map((s) => s.color)).size).toBe(2)
  })
})

describe('line up plots', () => {
  const page = { width: 800, height: 600 }
  const plot = (id: string, x: number, y: number): LayoutItem =>
    ({ ...(items[0] as LayoutItem), id, x, y, w: 200, h: 200 }) as LayoutItem
  it('puts the chosen plots in one row of equal size in reading order, centred, inside the margins', async () => {
    const { lineUpItems } = await import('./items')
    const all = [plot('c', 400, 300), plot('a', 0, 0), plot('b', 300, 0), plot('z', 10, 400)]
    const out = lineUpItems(all, ['a', 'b', 'c'], page, 'row', 36)
    const row = ['a', 'b', 'c'].map((id) => out.find((i) => i.id === id) as LayoutItem)
    expect(new Set(row.map((i) => i.y)).size).toBe(1)
    expect(new Set(row.map((i) => i.w)).size).toBe(1)
    expect(row[0]?.x ?? 0).toBeLessThan(row[1]?.x ?? 0)
    expect(row[1]?.x ?? 0).toBeLessThan(row[2]?.x ?? 0)
    const last = row[2] as LayoutItem
    expect(row[0]?.x ?? 0).toBeGreaterThanOrEqual(36)
    expect(last.x + last.w).toBeLessThanOrEqual(800 - 36)
    // aspect kept, an unchosen plot untouched
    expect((row[0] as LayoutItem).w).toBe((row[0] as LayoutItem).h)
    expect(out.find((i) => i.id === 'z')).toMatchObject({ x: 10, y: 400 })
  })
  it('puts them in one column that fits the page height', async () => {
    const { lineUpItems } = await import('./items')
    const all = [plot('a', 0, 0), plot('b', 300, 0), plot('c', 600, 0), plot('d', 0, 300)]
    const out = lineUpItems(all, ['a', 'b', 'c', 'd'], page, 'column', 36)
    expect(new Set(out.map((i) => i.x)).size).toBe(1)
    const last = out[3] as LayoutItem
    expect(last.y + last.h).toBeLessThanOrEqual(600 - 36)
    expect(out.every((i) => i.placed)).toBe(true)
  })
})

describe('custom grid', () => {
  const page = { width: 800, height: 600 }
  const plot = (id: string, x: number, y: number): LayoutItem =>
    ({ ...(items[0] as LayoutItem), id, x, y, w: 200, h: 200 }) as LayoutItem
  it('fills rows x columns in reading order and refuses a grid that is too small', async () => {
    const { gridUpItems } = await import('./items')
    const all = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      plot(id, (i % 3) * 250, Math.floor(i / 3) * 250),
    )
    const out = gridUpItems(all, ['a', 'b', 'c', 'd', 'e'], page, 2, 3, 36)
    const at = (id: string) => out.find((i) => i.id === id) as LayoutItem
    expect(new Set(['a', 'b', 'c'].map((id) => at(id).y)).size).toBe(1)
    expect(at('d').y).toBeGreaterThan(at('a').y)
    expect(at('d').x).toBe(at('a').x)
    expect(at('b').x).toBeGreaterThan(at('a').x)
    expect(gridUpItems(all, ['a', 'b', 'c', 'd', 'e'], page, 2, 2, 36)).toBe(all)
  })
})

describe('a population across samples', () => {
  // A4 landscape, as in the round-23 check: 5 samples, two populations
  const page = { width: 842, height: 595 }
  const plot = (id: string): LayoutItem =>
    ({ ...(items[0] as LayoutItem), id, x: 0, y: 0, w: 200, h: 200 }) as LayoutItem
  it('takes one row per population, never mixing two in a row', async () => {
    const { gridBlocks } = await import('./items')
    const a = ['a1', 'a2', 'a3', 'a4', 'a5']
    const b = ['b1', 'b2', 'b3', 'b4', 'b5']
    const out = gridBlocks([...a, ...b].map(plot), [a, b], page, 36) as LayoutItem[]
    const at = (id: string) => out.find((i) => i.id === id) as LayoutItem
    expect(new Set(a.map((id) => at(id).y)).size).toBe(1)
    expect(new Set(b.map((id) => at(id).y)).size).toBe(1)
    expect(at('b1').y).toBeGreaterThan(at('a1').y)
    expect(at('b1').x).toBe(at('a1').x)
    const last = at('a5')
    expect(last.x + last.w).toBeLessThanOrEqual(842 - 36)
    expect(out.every((i) => !i.placed)).toBe(true)
  })
  it('with many samples a population takes several rows, each starting a new one', async () => {
    const { gridBlocks } = await import('./items')
    const a = Array.from({ length: 12 }, (_, i) => `a${i}`)
    const b = Array.from({ length: 12 }, (_, i) => `b${i}`)
    const out = gridBlocks([...a, ...b].map(plot), [a, b], page, 36) as LayoutItem[]
    const at = (id: string) => out.find((i) => i.id === id) as LayoutItem
    const rowsOf = (ids: string[]) => new Set(ids.map((id) => at(id).y))
    const ra = rowsOf(a)
    const rb = rowsOf(b)
    expect(ra.size).toBeGreaterThan(1)
    expect([...ra].some((y) => rb.has(y))).toBe(false)
    expect(at('a0').w).toBeGreaterThanOrEqual(90)
  })
  it('gives up when the plots would be too small', async () => {
    const { gridBlocks } = await import('./items')
    const blocks = Array.from({ length: 8 }, (_, p) =>
      Array.from({ length: 12 }, (_, i) => `p${p}s${i}`),
    )
    expect(gridBlocks(blocks.flat().map(plot), blocks, page, 36)).toBeNull()
  })
})

describe('focus after deleting items', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
  it('goes to the next item left, else the one before, else nowhere', () => {
    expect(focusAfterRemoval(items, ['b'])).toBe('c')
    expect(focusAfterRemoval(items, ['b', 'c'])).toBe('d')
    expect(focusAfterRemoval(items, ['d'])).toBe('c')
    expect(focusAfterRemoval(items, ['c', 'd', 'a'])).toBe('b')
    expect(focusAfterRemoval(items, ['a', 'b', 'c', 'd'])).toBeNull()
    expect(focusAfterRemoval(items, ['x'])).toBeNull()
  })
})

describe('one sample for several items (#65)', () => {
  const [plot, label, overlay, text] = items as [LayoutItem, LayoutItem, LayoutItem, LayoutItem]
  const ov = (...samples: (string | null)[]) =>
    ({
      ...overlay,
      series: samples.map((sample) => ({ sample, population: null, color: '#000', label: null })),
    }) as LayoutItem
  it('reads the sample of plots, labels and overlays of one sample; not of comparing overlays', async () => {
    const { oneSampleOf } = await import('./items')
    expect(oneSampleOf(plot)).toBeNull()
    expect(oneSampleOf(label)).toBe('a')
    expect(oneSampleOf(ov('b', 'b', 'b'))).toBe('b')
    expect(oneSampleOf(ov(null, null))).toBeNull()
    expect(oneSampleOf(overlay)).toBeUndefined()
    expect(oneSampleOf(text)).toBeUndefined()
  })
  it('switches every series of a one-sample overlay and leaves comparisons alone', async () => {
    const { sampleSwitch } = await import('./items')
    expect(sampleSwitch(plot, 's2')).toEqual({ sample: 's2' })
    const one = sampleSwitch(ov(null, null), 's2') as { series: { sample: string }[] }
    expect(one.series.map((s) => s.sample)).toEqual(['s2', 's2'])
    expect(sampleSwitch(overlay, 's2')).toBeNull()
    expect(sampleSwitch(text, 's2')).toBeNull()
  })
})
