import type { Engine } from '@flowstate/engine'
import type { ParamInfo } from '@flowstate/schemas'
import {
  DEFAULT_GROUP_ID,
  type LayoutItem,
  type LayoutSheet,
  layoutSheet,
  newLayout,
  newWorkspace,
  reduce,
  type SampleDoc,
} from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { colorMapFn, colorMapLut } from './colormaps'
import { clearRenderCache, type RenderEnv } from './data'
import type { Rasterizer } from './raster'
import { renderPage } from './render'
import { labelTspans } from './svgText'
import { overlayTileSvg, plotTileSvg, wrapText } from './tile'

const param = (
  index: number,
  name: string,
  kind: ParamInfo['kind'],
  stain: string | null = null,
): ParamInfo => ({
  index,
  name,
  stain,
  range: 262144,
  kind,
  min: 0,
  max: 262144,
  p01: 0,
  p99: 200000,
  log_decoded: false,
})

const sample: SampleDoc = {
  id: 's1',
  name: 'Donor 1',
  nEvents: 1000,
  params: [
    param(1, 'FSC-A', 'scatter'),
    param(2, 'SSC-A', 'scatter'),
    param(3, 'CD3', 'fluor', 'CD3 BV421'),
  ],
  keywords: {},
  spillover: null,
  fcsKey: 's1',
  groupId: DEFAULT_GROUP_ID,
  compensationId: null,
  transforms: {},
  tags: {},
}

const lin = { type: 'linear' } as const
const logicle = { type: 'logicle', t: 262144, w: 0.5, m: 4.5, a: 0 } as const

function makeEnv(): RenderEnv {
  const doc = newWorkspace()
  reduce(doc, { type: 'addSample', sample })
  reduce(doc, {
    type: 'addGate',
    groupId: DEFAULT_GROUP_ID,
    gate: {
      id: 'g1',
      name: 'Lymphs',
      parent: null,
      dims: [
        { param: 'FSC-A', transform: lin },
        { param: 'SSC-A', transform: lin },
      ],
      shape: { kind: 'rect', x: [50000, 150000], y: [10000, 90000] },
    },
  })
  const bins = (n: number) =>
    Float32Array.from({ length: n }, (_, i) => Math.max(0, 50 - Math.abs(i - n / 2)))
  const engine = {
    async axisInfo(t: { type: string }) {
      return t.type === 'linear'
        ? {
            default_range: [0, 262144],
            ticks: [0, 100000, 200000].map((v) => ({
              value: v,
              label: `${v / 1000}K`,
              major: true,
            })),
          }
        : {
            default_range: [0, 1],
            ticks: [
              { value: 0.2, label: '0', major: true },
              { value: 0.6, label: '10⁴', major: true },
            ],
          }
    },
    async axisTicks() {
      return [{ value: 0.5, label: '0', major: true }]
    },
    async evaluate() {
      return { total: 1000, counts: { g1: 680 } }
    },
    async hist2d(r: { bins: [number, number] }) {
      const [nx, ny] = r.bins
      return { nx, ny, max: 9, count: 1000, data: new Float32Array(nx * ny).fill(3) }
    },
    async hist1d(r: { bins: number }) {
      return { bins: r.bins, max: 50, count: 1000, data: bins(r.bins) }
    },
    async points() {
      return { n: 2, total: 2, data: Float32Array.of(1, 2, 3, 4) }
    },
    async stats() {
      return {
        results: {
          __all__: { count: 1000, params: { CD3: { median: 1234.5 } } },
          g1: { count: 680, params: { CD3: { median: 4321 } } },
        },
      }
    },
  } as unknown as Engine
  const raster: Rasterizer = {
    async density() {
      return 'data:image/png;base64,DENSITY'
    },
    async dots() {
      return 'data:image/png;base64,DOTS'
    },
    async svgToPng() {
      return new Blob(['png'])
    },
  }
  return { engine, doc, engineIdOf: () => 'e1', compVersionOf: () => 0, scale: 2, raster }
}

const item = <T extends Partial<LayoutItem>>(o: T) =>
  ({ id: 'i', x: 20, y: 20, w: 300, h: 240, ...o }) as LayoutItem

describe('colour maps', () => {
  it('end points and monotone lightness for grayscale', () => {
    expect(colorMapFn('inferno')(0)).toEqual([0, 0, 4])
    expect(colorMapFn('grayscale')(1)).toEqual([0, 0, 0])
    const lut = colorMapLut('grayscale')
    expect(lut.length).toBe(768)
    expect((lut[0] ?? 0) > (lut[765] ?? 0)).toBe(true)
  })
})

describe('svg text', () => {
  it('raises superscripts as tspans (standard PDF fonts lack them)', () => {
    const s = labelTspans('−10³', 8)
    expect(s).toContain('<tspan dy=')
    expect(s).toContain('>3</tspan>')
    expect(s).not.toContain('³')
  })
  it('escapes markup', () => {
    expect(labelTspans('a<b & "c"', 8)).toBe('a&lt;b &amp; &quot;c&quot;')
  })
  it('wraps words to the box width', () => {
    expect(wrapText('alpha beta gamma delta', 60, 10).length).toBeGreaterThan(1)
    expect(wrapText('a\nb', 500, 10)).toEqual(['a', 'b'])
  })
})

describe('plot tile', () => {
  it('serialises a density tile with a gate (snapshot)', () => {
    const style = newLayout('l', 'L', DEFAULT_GROUP_ID).style
    const svg = plotTileSvg({
      w: 200,
      h: 180,
      style,
      title: 'Lymphs',
      kind: 'density',
      x: {
        range: [0, 262144],
        ticks: [
          { value: 0, label: '0', major: true },
          { value: 100000, label: '100K', major: true },
        ],
        label: 'FSC-A',
      },
      y: {
        range: [0, 262144],
        ticks: [
          { value: 0, label: '0', major: true },
          { value: 200000, label: '200K', major: true },
        ],
        label: 'SSC-A',
      },
      imageHref: 'data:image/png;base64,AAAA',
      grid: null,
      hist: null,
      gates: [
        {
          id: 'g',
          name: 'Gate',
          shape: { kind: 'rect', x: [50000, 150000], y: [10000, 90000] },
          text: 'Gate  68%',
        },
      ],
    })
    expect(svg).toMatchSnapshot()
  })
})

describe('renderPage', () => {
  it('draws every item kind with axis labels, gates and expanded tokens', async () => {
    clearRenderCache()
    const env = makeEnv()
    const layout: LayoutSheet = {
      ...newLayout('l1', 'Figure 1', DEFAULT_GROUP_ID),
      items: [
        item({
          id: 'p',
          kind: 'plot',
          sample: null,
          population: null,
          x_dim: { param: 'FSC-A', transform: lin },
          y_dim: { param: 'SSC-A', transform: lin },
          plotKind: 'density',
          xRange: null,
          yRange: null,
          title: null,
        }),
        item({
          id: 'h',
          kind: 'plot',
          x: 340,
          sample: null,
          population: 'g1',
          x_dim: { param: 'CD3', transform: logicle },
          y_dim: null,
          plotKind: 'histogram',
          xRange: null,
          yRange: null,
          title: '',
        }),
        item({
          id: 't',
          kind: 'text',
          y: 300,
          h: 30,
          text: 'Sample {sample}',
          fontSize: 12,
          bold: true,
          color: '#000000',
          align: 'left',
        }),
        item({
          id: 'b',
          kind: 'table',
          y: 340,
          h: 60,
          sample: null,
          populations: [null, 'g1'],
          stats: ['count', 'percent_parent', 'median'],
          param: 'CD3',
          fontSize: 8,
        }),
        item({
          id: 'l',
          kind: 'label',
          y: 420,
          h: 30,
          sample: null,
          population: 'g1',
          fontSize: 9,
        }),
        item({
          id: 'o',
          kind: 'overlay',
          x: 340,
          y: 300,
          x_dim: { param: 'CD3', transform: logicle },
          xRange: null,
          title: null,
          series: [
            { sample: null, population: null, color: '#E69F00', label: null },
            { sample: null, population: 'g1', color: '#0072B2', label: null },
          ],
        }),
        item({
          id: 'd',
          kind: 'plot',
          y: 470,
          sample: null,
          population: 'g1',
          x_dim: { param: 'FSC-A', transform: lin },
          y_dim: { param: 'SSC-A', transform: lin },
          plotKind: 'dot',
          xRange: null,
          yRange: null,
          title: null,
        }),
        item({
          id: 'c',
          kind: 'plot',
          y: 470,
          x: 340,
          sample: null,
          population: null,
          x_dim: { param: 'FSC-A', transform: lin },
          y_dim: { param: 'SSC-A', transform: lin },
          plotKind: 'contour',
          xRange: null,
          yRange: null,
          title: null,
        }),
      ],
    }
    const { svg, width, height } = await renderPage(env, layout, 's1')
    expect(width).toBe(842)
    expect(height).toBe(595)
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('FSC-A')
    expect(svg).toContain('SSC-A')
    expect(svg).toContain('CD3 · CD3 BV421')
    expect(svg).toContain('Lymphs  68.0%') // gate label with % of parent
    expect(svg).toContain('Sample Donor 1')
    expect(svg).toContain('DENSITY')
    expect(svg).toContain('DOTS')
    expect(svg).toContain('4321')
    expect(svg).not.toContain('NaN')
    expect(svg).not.toContain('undefined')
    // Legend appears for the two-series overlay, in text ink.
    expect(svg).toContain('All events')
  })

  it('shows a placeholder, not an exception, when the sample is not loaded', async () => {
    const env = { ...makeEnv(), engineIdOf: () => undefined }
    const layout: LayoutSheet = {
      ...newLayout('l1', 'F', DEFAULT_GROUP_ID),
      items: [
        item({
          id: 'p',
          kind: 'plot',
          sample: null,
          population: null,
          x_dim: { param: 'FSC-A', transform: lin },
          y_dim: null,
          plotKind: 'histogram',
          xRange: null,
          yRange: null,
          title: null,
        }),
      ],
    }
    const { svg } = await renderPage(env, layout, 's1')
    expect(svg).toContain('Sample not loaded')
  })
})

describe('plot style options', () => {
  const style = newLayout('l', 'L', DEFAULT_GROUP_ID).style
  const lin = { kind: 'linear', min: 0, max: 262144 } as never
  const bins = new Float32Array(64).fill(1)
  const spec = (legend: 'inside' | 'outside') => ({
    w: 300,
    h: 200,
    style,
    title: null,
    x: { range: [0, 1] as [number, number], ticks: [], label: 'X' },
    series: [
      { color: '#E69F00', label: 'Alpha cells', bins },
      { color: '#0072B2', label: 'Beta cells', bins },
    ],
    legend,
  })
  const legendX = (svg: string) => {
    const m = /<text x="([\d.]+)"[^>]*>Alpha cells/.exec(svg)
    return Number(m?.[1])
  }
  it('outside legend sits right of the plot box, inside sits within it', () => {
    const inside = overlayTileSvg(spec('inside'))
    const outside = overlayTileSvg(spec('outside'))
    const boxRight = (svg: string) => {
      const m = /<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/.exec(svg)
      return Number(m?.[1]) + Number(m?.[2])
    }
    expect(legendX(inside)).toBeLessThan(boxRight(inside))
    expect(legendX(outside)).toBeGreaterThan(boxRight(outside))
    expect(boxRight(outside)).toBeLessThan(boxRight(inside)) // plot narrows to make room
  })
  it('passes point shape and a scaled marker size to the rasteriser', async () => {
    const env = makeEnv()
    const seen: {
      shape?: string | undefined
      size?: number | undefined
      sizeMul?: number | undefined
    }[] = []
    env.raster = {
      ...env.raster,
      async dots(a) {
        seen.push({ shape: a.shape, size: a.size })
        return 'data:image/png;base64,D'
      },
      async density(a) {
        seen.push({ shape: a.shape, sizeMul: a.sizeMul })
        return 'data:image/png;base64,X'
      },
    }
    const layout = layoutSheet(newLayout('l', 'L', DEFAULT_GROUP_ID))
    const mk = (id: string, plotKind: 'dot' | 'density', extra: object) =>
      item({
        id,
        kind: 'plot',
        sample: null,
        population: null,
        x_dim: { param: 'FSC-A', transform: lin },
        y_dim: { param: 'SSC-A', transform: lin },
        plotKind,
        xRange: null,
        yRange: null,
        title: null,
        ...extra,
      })
    layout.items = [
      mk('a', 'dot', { dotSize: 2, pointShape: 'square' }),
      mk('b', 'density', { dotSize: 1.4 }),
    ]
    await renderPage(env, layout, 's1')
    expect(seen[0]).toEqual({ shape: 'square', size: 2 * env.scale })
    expect(seen[1]?.shape).toBe('circle')
    expect(seen[1]?.sizeMul).toBeCloseTo(1.4 / 0.7)
  })
})
