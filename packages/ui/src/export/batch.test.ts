import type { Engine } from '@flowstate/engine'
import {
  DEFAULT_GROUP_ID,
  fixedPageSamples,
  type LayoutItem,
  layoutSheets,
  newLayout,
  newWorkspace,
  reduce,
  type SampleDoc,
} from '@flowstate/state'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { exportOrder, exportPngZip } from './batch'
import type { RenderEnv } from './data'

const sample = (id: string, name: string): SampleDoc => ({
  id,
  name,
  nEvents: 10,
  params: [],
  keywords: {},
  spillover: null,
  fcsKey: id,
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms: {},
  tags: {},
})

const text = (id: string, body: string): LayoutItem => ({
  id,
  kind: 'text',
  x: 10,
  y: 10,
  w: 200,
  h: 20,
  text: body,
  fontSize: 10,
  bold: false,
  color: '#000000',
  align: 'left',
})

describe('multi-page export', () => {
  it('renders every page for every sample, sample by sample, pages in order', async () => {
    const doc = newWorkspace()
    reduce(doc, { type: 'addSample', sample: sample('a', 'Donor A') })
    reduce(doc, { type: 'addSample', sample: sample('b', 'Donor B') })
    const layout = newLayout('l', 'Fig', DEFAULT_GROUP_ID)
    layout.pages = [
      { id: 'p1', items: [text('t1', 'first page')] },
      { id: 'p2', items: [text('t2', 'second page')] },
    ]
    const rendered: string[] = []
    const env: RenderEnv = {
      engine: {} as Engine,
      doc,
      engineIdOf: () => undefined,
      compVersionOf: () => 0,
      scale: 1,
      raster: {
        async density() {
          return ''
        },
        async dots() {
          return ''
        },
        async svgToPng(svg: string) {
          rendered.push(svg.includes('first page') ? 'p1' : 'p2')
          return new Blob([svg])
        },
      },
    }
    const zip = await exportPngZip(env, layoutSheets(layout), ['a', 'b'])
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()))
    expect(Object.keys(files)).toEqual([
      'Donor_A_p1.png',
      'Donor_A_p2.png',
      'Donor_B_p1.png',
      'Donor_B_p2.png',
    ])
    expect(rendered).toEqual(['p1', 'p2', 'p1', 'p2'])
    expect(strFromU8(files['Donor_B_p2.png'] as Uint8Array)).toContain('second page')
  })

  it('pages pinned to a sample are drawn once, for their own sample', async () => {
    const doc = newWorkspace()
    reduce(doc, { type: 'addSample', sample: sample('a', 'Donor A') })
    reduce(doc, { type: 'addSample', sample: sample('b', 'Donor B') })
    const layout = newLayout('l', 'Fig', DEFAULT_GROUP_ID)
    layout.pages = [
      { id: 'p1', items: [text('t1', 'pinned {sample}')], sample: 'a' },
      { id: 'p2', items: [text('t2', 'pinned {sample}')], sample: 'b' },
      { id: 'p3', items: [text('t3', 'repeat {sample}')] },
    ]
    const env = {
      engine: {} as Engine,
      doc,
      engineIdOf: () => undefined,
      compVersionOf: () => 0,
      scale: 1,
      raster: {
        density: async () => '',
        dots: async () => '',
        svgToPng: async (svg: string) => new Blob([svg]),
      },
    } as RenderEnv
    const zip = await exportPngZip(env, layoutSheets(layout), ['a', 'b'])
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()))
    expect(Object.keys(files)).toEqual([
      'Donor_A_p1.png',
      'Donor_A_p3.png',
      'Donor_B_p2.png',
      'Donor_B_p3.png',
    ])
    expect(strFromU8(files['Donor_B_p2.png'] as Uint8Array)).toContain('pinned Donor B')
    expect(strFromU8(files['Donor_B_p3.png'] as Uint8Array)).toContain('repeat Donor B')
  })

  it('orders exports by sample, then page; pinned pages go with their sample', () => {
    const samples = { a: {}, b: {}, c: {}, d: {} }
    // A repeating page 1, then one page pinned to each donor (the strategy "one page per sample").
    const sheets = [
      { sample: null },
      { sample: 'a' },
      { sample: 'b' },
      { sample: 'c' },
      { sample: 'd' },
    ]
    const order = exportOrder(samples, sheets, ['a', 'b', 'c', 'd']).map(
      (o) => `${o.sampleId}${o.pageIndex + 1}`,
    )
    expect(order).toEqual(['a1', 'a2', 'b1', 'b3', 'c1', 'c4', 'd1', 'd5'])
    // A page pinned to a sample outside the export comes last; a deleted sample's page repeats.
    expect(
      exportOrder({ a: {}, x: {} }, [{ sample: 'x' }, { sample: 'gone' }], ['a']).map(
        (o) => `${o.sampleId}${o.pageIndex + 1}`,
      ),
    ).toEqual(['a2', 'x1'])
  })

  it('a page whose plots are all fixed to samples is exported once, with its first sample', () => {
    const samples = { a: {}, b: {}, c: {} }
    const plot = (sample: string | null) => ({ kind: 'plot', sample }) as never
    const sheets = [
      { sample: null, items: [plot(null)] },
      // a comparison page: b and c side by side
      { sample: null, items: [plot('b'), plot('c'), { kind: 'text', text: '{sample}' } as never] },
    ]
    expect(
      exportOrder(samples, sheets, ['a', 'b', 'c']).map((o) => `${o.sampleId}${o.pageIndex + 1}`),
    ).toEqual(['a1', 'b1', 'b2', 'c1'])
    // one sample's own file keeps the layout's page order, also for the second sample shown
    expect(
      exportOrder(samples, sheets, ['c']).map((o) => `${o.sampleId}${o.pageIndex + 1}`),
    ).toEqual(['c1', 'c2'])
    expect(fixedPageSamples(samples, sheets[1] as never)).toEqual(['b', 'c'])
    expect(fixedPageSamples(samples, sheets[0] as never)).toEqual([])
  })

  it('a single sheet keeps the one-file-per-sample names', async () => {
    const doc = newWorkspace()
    reduce(doc, { type: 'addSample', sample: sample('a', 'Donor A') })
    const layout = newLayout('l', 'Fig', DEFAULT_GROUP_ID)
    const env = {
      engine: {} as Engine,
      doc,
      engineIdOf: () => undefined,
      compVersionOf: () => 0,
      scale: 1,
      raster: {
        density: async () => '',
        dots: async () => '',
        svgToPng: async (svg: string) => new Blob([svg]),
      },
    } as RenderEnv
    const [sheet] = layoutSheets(layout)
    if (!sheet) throw new Error('no page')
    const zip = await exportPngZip(env, sheet, ['a'])
    expect(Object.keys(unzipSync(new Uint8Array(await zip.arrayBuffer())))).toEqual(['Donor_A.png'])
  })
})
