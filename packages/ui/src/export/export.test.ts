import type { Engine } from '@flowstate/engine'
import { makeMapper } from '@flowstate/plot-engine'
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
import { beforeAll, describe, expect, it } from 'vitest'
import { exportPng, exportSvg } from './batch'
import {
  COLOR_MAP_LABELS,
  colorMapFn,
  colorMapLut,
  contourColors,
  normalizeColorMap,
} from './colormaps'
import { clearRenderCache, type RenderEnv } from './data'
import { embedSvgFonts, fontKind, glyphIds, setFontBytes, subsetTtf } from './fonts'
import { crc32, pngDpi, withPngDpi } from './png'
import type { Rasterizer } from './raster'
import { dedupeImages, renderPage, saturatedEdges } from './render'
import { asciiSuperscripts, labelTspans, tightSuperscripts, unicodeSuperscripts } from './svgText'
import {
  gateLabelSvg,
  gatesSvg,
  overlayTileSvg,
  placeGateLabels,
  plotBoxOf,
  plotTileSvg,
  textHeight,
  wrapText,
} from './tile'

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

/** Values the mock engine was asked to convert into scale units. */
const converted: number[][] = []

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
    async convert(_t: unknown, vals: number[]) {
      converted.push(vals)
      return vals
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
  it('every offered map has its own colours, and an unknown name reads as viridis', () => {
    const mids = Object.keys(COLOR_MAP_LABELS).map((k) =>
      colorMapFn(k as keyof typeof COLOR_MAP_LABELS)(0.5).join(),
    )
    expect(new Set(mids).size).toBe(mids.length)
    expect(Object.keys(COLOR_MAP_LABELS)).toEqual(
      expect.arrayContaining(['pseudocolor', 'inferno', 'magma', 'plasma', 'turbo']),
    )
    // the pseudocolour scale runs from blue to red
    const [lo, hi] = [colorMapFn('pseudocolor')(0), colorMapFn('pseudocolor')(1)]
    expect(lo[2]).toBeGreaterThan(lo[0])
    expect(hi[0]).toBeGreaterThan(hi[2])
    expect(normalizeColorMap('from-a-newer-version' as never)).toBe('viridis')
  })
  it('the retired rainbow map reads as FlowState and is not offered', () => {
    expect(Object.keys(COLOR_MAP_LABELS)).not.toContain('rainbow')
    expect(Object.values(COLOR_MAP_LABELS).join()).not.toMatch(/rainbow/i)
    expect(colorMapFn('rainbow')(0.5)).toEqual(colorMapFn('flowstate')(0.5))
    expect([...colorMapLut('rainbow')]).toEqual([...colorMapLut('flowstate')])
    expect(normalizeColorMap('rainbow')).toBe('flowstate')
  })
  it('contour colours: one ink colour, or stepped along the map', () => {
    expect(new Set(contourColors('single', 'viridis', 5, '#111')).size).toBe(1)
    expect(new Set(contourColors('level', 'viridis', 5, '#111')).size).toBe(5)
  })
})

describe('svg text', () => {
  it('raises superscripts as tspans (standard PDF fonts lack them)', () => {
    const s = labelTspans('−10³', 8)
    expect(s).toContain('<tspan dy=')
    expect(s).toContain('>3</tspan>')
    expect(s).not.toContain('³')
  })
  it('turns raised exponents back into one Unicode run for embedded-font PDFs', () => {
    expect(unicodeSuperscripts(`<text>${labelTspans('10²', 8)}</text>`)).toBe('<text>10²</text>')
    expect(unicodeSuperscripts(`<text>${labelTspans('−10⁴⁵', 8)}</text>`)).toBe(
      '<text>−10⁴⁵</text>',
    )
    // Liberation has no ⁰ or ⁻: those stay raised tspans.
    expect(unicodeSuperscripts(labelTspans('10¹⁰', 8))).toContain('<tspan')
  })
  it('copies superscripts without a stray space', () => {
    expect(tightSuperscripts('10 ³')).toBe('10³')
    expect(tightSuperscripts('CD3 (10\u00a0⁴ \u200b⁵)')).toBe('CD3 (10⁴⁵)')
    expect(tightSuperscripts('x ² y')).toBe('x² y')
    expect(tightSuperscripts('plain text 5')).toBe('plain text 5')
    expect(asciiSuperscripts('10³ and 10⁻²')).toBe('10^3 and 10^-2')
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
    expect(seen[1]?.sizeMul).toBeCloseTo(1.4 / 2.5)
  })
})

describe('text items', () => {
  it('wrapped text needs more height; long words are split, not overflowing', () => {
    const one = textHeight('Title', 400, 14)
    const three = textHeight(
      'Donor: panel_donor1 | group All Samples | Layout 1 | 2026-10-20',
      200,
      14,
    )
    expect(three).toBeGreaterThan(one * 2)
    expect(wrapText('x'.repeat(50), 100, 10).every((l) => l.length * 10 * 0.53 <= 100)).toBe(true)
  })
})

describe('overlay normalised to mode', () => {
  const style = newLayout('l', 'L', DEFAULT_GROUP_ID).style
  // A pile in the first bin (events below the log axis minimum) and a small on-scale peak.
  const bins = new Float32Array(64)
  bins[0] = 5000
  for (let i = 20; i < 40; i++) bins[i] = 100 - Math.abs(30 - i) * 8
  const ys = (svg: string) =>
    [
      ...(/<path d="([^"]+)" fill="none" stroke="#000000"/.exec(svg)?.[1] ?? '').matchAll(
        /L[\d.]+ ([\d.]+)/g,
      ),
    ].map((m) => Number(m[1]))
  const tile = (clampedLow: boolean) =>
    overlayTileSvg({
      w: 300,
      h: 200,
      style,
      title: null,
      x: { range: [0, 1], ticks: [], label: 'CD3' },
      series: [{ color: '#000000', label: 'A', bins, clamp: { clampedLow } }],
    })
  it('ignores the clamped edge pile when finding the mode', () => {
    const top = Math.min(...ys(tile(true)))
    const naive = Math.min(...ys(tile(false)).slice(5))
    // With the pile left out the on-scale peak reaches (almost) the top of the box.
    expect(top).toBeLessThan(naive - 50)
  })
})

describe('gate labels', () => {
  const style = { ...newLayout('l', 'L', DEFAULT_GROUP_ID).style, gateLabelFont: 14 }
  const m = makeMapper({ x: 40, y: 20, w: 160, h: 120 }, [0, 100], [0, 100])
  const quads = (['UL', 'UR', 'LR', 'LL'] as const).map((q, i) => ({
    id: q,
    name: q,
    shape: {
      kind: 'rect' as const,
      x: (q.endsWith('L') ? [null, 50] : [50, null]) as [number | null, number | null],
      y: (q.startsWith('U') ? [50, null] : [null, 50]) as [number | null, number | null],
    },
    text: `Quadrant ${i + 1}  12.5%`,
  }))
  it('keeps quadrant labels in their corners, inside the frame, at a large font', () => {
    const placed = placeGateLabels(m, quads, 14)
    const left = (l: (typeof placed)[number]) =>
      l.anchor === 'start' ? l.x : l.anchor === 'end' ? l.x - l.w : l.x - l.w / 2
    for (const l of placed) {
      expect(left(l)).toBeGreaterThanOrEqual(40)
      expect(left(l) + l.w).toBeLessThanOrEqual(200 + 0.01)
      expect(l.y).toBeGreaterThan(20 + 14 * 0.7)
      expect(l.y).toBeLessThanOrEqual(140)
    }
    const ul = placed.find((l) => l.id === 'UL')
    const lr = placed.find((l) => l.id === 'LR')
    expect(ul?.anchor).toBe('start')
    expect(lr?.anchor).toBe('end')
    expect(ul && lr && ul.y < lr.y).toBe(true)
  })
  const real = (w: number) => {
    const mm = makeMapper({ x: 40, y: 20, w, h: 120 }, [0, 100], [0, 100])
    const names = { UL: 'Q1 (UL)', UR: 'Q2 (UR)', LR: 'Q3 (LR)', LL: 'Q4 (LL)' }
    const pct = { UL: '0%', UR: '10.0%', LR: '7.57%', LL: '82.4%' }
    const gs = quads.map((q) => {
      const k = q.id as keyof typeof names
      return { ...q, name: names[k], text: `${names[k]}  ${pct[k]}` }
    })
    return { mm, placed: placeGateLabels(mm, gs, 14) }
  }
  const rowsApart = (placed: ReturnType<typeof placeGateLabels>) => {
    for (const [l, r] of [
      ['UL', 'UR'],
      ['LL', 'LR'],
    ] as const) {
      const a = placed.find((p) => p.id === l)
      const b = placed.find((p) => p.id === r)
      if (!a || !b) throw new Error('label missing')
      // The two corner labels of a row never overprint (unless nudged onto other lines).
      const sameLines = Math.abs(a.y - b.y) < Math.max(a.font, b.font) * a.lines.length
      if (sameLines) expect(a.x + a.w).toBeLessThan(b.x - b.w)
    }
  }
  it('quadrant labels keep the set size: a crowded row splits, then shows the percentage', () => {
    const wide = real(300)
    expect(wide.placed.every((l) => l.font === 14 && l.lines.length === 1)).toBe(true)
    const narrow = real(160)
    rowsApart(narrow.placed)
    expect(narrow.placed.every((l) => l.font === 14)).toBe(true)
    // Narrower: two lines (name / percentage) at the same size.
    const two = real(130)
    rowsApart(two.placed)
    expect(two.placed.find((l) => l.id === 'LL')?.lines).toEqual(['Q4 (LL)', '82.4%'])
    // Tiny: the percentage alone, the full label kept as a tooltip in the SVG.
    const tiny = real(70)
    const t = tiny.placed.find((l) => l.id === 'LL')
    expect(t?.font).toBe(14)
    expect(t?.lines).toEqual(['82.4%'])
    expect(t && gateLabelSvg(t)).toContain('<title>Q4 (LL)  82.4%</title>')
  })
  it('a quadrant label moves to a free corner of its quadrant instead of covering the population', () => {
    // A dense population along the left edge of the UL quadrant.
    const nx = 20
    const counts = new Float32Array(nx * nx)
    for (let j = 10; j < 20; j++) for (let i = 0; i < 3; i++) counts[j * nx + i] = 100
    const free = placeGateLabels(m, quads, 10)
    const busy = placeGateLabels(m, quads, 10, { counts, nx, ny: nx })
    const ul0 = free.find((l) => l.id === 'UL')
    const ul = busy.find((l) => l.id === 'UL')
    expect(ul0?.anchor).toBe('start') // the plot's corner by default
    expect(ul?.anchor).toBe('end') // by the vertical split instead
    expect(ul && ul.x).toBeLessThanOrEqual(m.px(50))
    expect(ul?.font).toBe(10)
  })
  it('a signed quadrant label stays clear of a split line near the edge', () => {
    // the vertical split at 25%: the left quadrants are narrow
    const mm = makeMapper({ x: 40, y: 20, w: 240, h: 160 }, [0, 100], [0, 100])
    const names = {
      UL: 'Helios-PE-A− FoxP3-Alexa Fluor™ 647-A+',
      UR: 'Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A+',
      LR: 'Helios-PE-A+ FoxP3-Alexa Fluor™ 647-A−',
      LL: 'Helios-PE-A− FoxP3-Alexa Fluor™ 647-A−',
    }
    const gs = quads.map((q) => {
      const k = q.id as keyof typeof names
      const shape = {
        ...q.shape,
        x: (k.endsWith('L') ? [null, 25] : [25, null]) as [number | null, number | null],
      }
      return { ...q, shape, name: names[k], text: `${names[k]}  4.2%` }
    })
    const placed = placeGateLabels(mm, gs, 10)
    const split = mm.px(25)
    for (const id of ['UL', 'LL']) {
      const l = placed.find((p) => p.id === id)
      expect(l?.anchor).toBe('start')
      expect((l?.x ?? 0) + (l?.w ?? 0)).toBeLessThan(split)
      // one marker a line when the name does not fit the quadrant
      expect(l?.lines.slice(0, -1).join(' ')).toMatch(/^Hel\S*− Fox\S*[+−]$/)
      expect(l?.lines.at(-1)).toBe('4.2%')
      expect(l?.title).toBeDefined()
    }
  })
  it('a quadrant narrower than any name shows its percentage alone, clear of the split', () => {
    // a layout plot 183×166 at 8 pt, the vertical split at a fifth of the axis
    const box = plotBoxOf(183, 166, { ...style, axisFont: 10, tickFont: 8 }, true)
    const mm = makeMapper(box, [0, 1], [0, 1])
    const name = 'Helios-PE-A− FoxP3-Alexa Fluor™ 647-A+'
    const gs = quads.map((q) => ({
      ...q,
      shape: {
        ...q.shape,
        x: (q.id.endsWith('L') ? [null, 0.205] : [0.205, null]) as [number | null, number | null],
        y: (q.id.startsWith('U') ? [0.284, null] : [null, 0.284]) as [number | null, number | null],
      },
      name,
      text: `${name}  4.2%`,
    }))
    const placed = placeGateLabels(mm, gs, 8)
    for (const id of ['UL', 'LL']) {
      const l = placed.find((p) => p.id === id)
      expect(l?.lines).toEqual(['4.2%'])
      // clear of the split line by the gap a label keeps from it
      expect((l?.x ?? 0) + (l?.w ?? 0)).toBeLessThanOrEqual(mm.px(0.205) - 4)
      expect(l?.title).toBe(`${name}  4.2%`)
    }
    expect(placed.find((p) => p.id === 'UR')?.lines[0]).toMatch(/^Helios/)
  })
  it('a label inside a gate narrower than it goes on two lines between its sides', () => {
    const box = plotBoxOf(183, 166, { ...style, axisFont: 10, tickFont: 8 }, true)
    const mm = makeMapper(box, [-0.2, 1], [0, 262144])
    const live = {
      id: 'live',
      name: 'Live',
      // reaching past the top of the plot, so the label goes inside
      shape: {
        kind: 'rect' as const,
        x: [-0.176, 0.19] as [number, number],
        y: [55350, 265569] as [number, number],
      },
      text: 'Live  81.5%',
    }
    const [l] = placeGateLabels(mm, [live], 8)
    expect(l?.lines).toEqual(['Live', '81.5%'])
    const half = ((l?.w ?? 0) * 1.0) / 2
    expect((l?.x ?? 0) - half).toBeGreaterThan(mm.px(-0.176))
    expect((l?.x ?? 0) + half).toBeLessThan(mm.px(0.19))
    // narrower than even "81.5%": beside the gate, not across its side
    const thin = { ...live, shape: { ...live.shape, x: [-0.2, 0.0] as [number, number] } }
    const [t] = placeGateLabels(mm, [thin], 8)
    expect((t?.x ?? 0) - (t?.w ?? 0) / 2).toBeGreaterThan(mm.px(0.0))
  })
  it('gate labels sit on a semi-opaque halo', () => {
    const [l] = placeGateLabels(m, quads.slice(0, 1), 10)
    const svg = l ? gateLabelSvg(l) : ''
    expect(svg).toMatch(/^<rect [^>]*fill="#ffffff" fill-opacity="0\.\d+"\/><text/)
  })
  it('clamps labels of gates at the edge inside the frame and nudges overlapping ones apart', () => {
    const edge = [
      {
        id: 'a',
        name: 'a',
        shape: {
          kind: 'rect' as const,
          x: [0, 10] as [number, number],
          y: [90, 100] as [number, number],
        },
        text: 'Edge gate 50%',
      },
      {
        id: 'b',
        name: 'b',
        shape: {
          kind: 'rect' as const,
          x: [2, 12] as [number, number],
          y: [88, 100] as [number, number],
        },
        text: 'Other gate 40%',
      },
    ]
    const [a, b] = placeGateLabels(m, edge, 10)
    expect(a && a.x - a.w / 2).toBeGreaterThanOrEqual(40)
    expect(a?.y).toBeGreaterThan(20)
    expect(a && b && Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(10)
    // shortened to the narrow gate, the percentage whole
    expect(a?.text.endsWith(' 50%')).toBe(true)
    expect(gatesSvg(m, edge, { ...style, gateLabelFont: 10 })).toContain(a?.text ?? 'Edge gate')
  })
})

describe('PNG resolution', () => {
  // Smallest valid PNG: signature, IHDR, IEND.
  const png = Uint8Array.from([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0,
    0, 0, 31, 21, 196, 137, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ])
  it('writes a pHYs chunk with the chosen dpi, replacing an old one', () => {
    const at300 = withPngDpi(png, 300)
    expect(pngDpi(at300)).toBe(300)
    expect(at300.length).toBe(png.length + 21)
    const at600 = withPngDpi(at300, 600)
    expect(pngDpi(at600)).toBe(600)
    expect(at600.length).toBe(at300.length)
    expect(crc32(new TextEncoder().encode('IEND'))).toBe(0xae426082)
    expect(withPngDpi(new Uint8Array([1, 2, 3]), 300)).toEqual(new Uint8Array([1, 2, 3]))
  })
})

describe('per-plot axis options', () => {
  it('hides axis text, applies data-unit limits, and a gate label size of 0 hides labels', async () => {
    clearRenderCache()
    converted.length = 0
    const env = makeEnv()
    const base = newLayout('l2', 'Fig', DEFAULT_GROUP_ID)
    const layout: LayoutSheet = {
      ...base,
      style: { ...base.style, gateLabelFont: 0 },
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
          title: '',
          showXLabel: false,
          xLim: [null, 120000],
        }),
      ],
    }
    const { svg } = await renderPage(env, layout, 's1')
    expect(svg).not.toContain('>FSC-A<')
    expect(svg).toContain('>SSC-A<')
    expect(svg).not.toContain('Lymphs  68')
    expect(svg).toContain('stroke-width="0.9"') // the gate outline stays
    expect(converted).toContainEqual([120000])
  })
})

describe('histogram normalisation', () => {
  const style = newLayout('l', 'L', DEFAULT_GROUP_ID).style
  const bins = Float32Array.from({ length: 128 }, (_, i) => 1000 * Math.exp(-((i - 60) ** 2) / 50))
  const tile = (histNorm?: 'max' | 'count' | 'total') =>
    plotTileSvg({
      w: 300,
      h: 220,
      style,
      title: null,
      kind: 'histogram',
      x: { range: [0, 1], ticks: [], label: 'CD3' },
      y: { range: [0, 1], ticks: [], label: '' },
      imageHref: null,
      grid: null,
      hist: bins,
      ...(histNorm ? { histNorm } : {}),
      gates: [],
    })
  const outline = (svg: string) =>
    [
      ...(/<path d="([^"]+)" fill="none" stroke="#111111"/.exec(svg)?.[1] ?? '').matchAll(
        /L[\d.]+ ([\d.]+)/g,
      ),
    ].map((m) => Number(m[1]))
  const frame = (svg: string) => {
    const m = /<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" fill="#ffffff"/.exec(
      svg,
    )
    return { y: Number(m?.[1]), h: Number(m?.[2]) }
  }
  it('defaults to % of max with the mode at about 90% of the height, never touching the frame', () => {
    const svg = tile()
    const { y, h } = frame(svg)
    const top = Math.min(...outline(svg))
    const peak = (y + h - top) / h
    expect(peak).toBeLessThan(0.95)
    expect(peak).toBeGreaterThan(0.85)
    expect(svg).toContain('>% of max<')
    expect(svg).not.toContain('Normalised to mode')
  })
  it('counts and % of total label the axis to match', () => {
    const c = tile('count')
    expect(c).toContain('>Count<')
    expect(c).toContain('>1000<') // a round tick near the peak count
    const t = tile('total')
    expect(t).toContain('>% of total<')
    const { y, h } = frame(t)
    expect((y + h - Math.min(...outline(t))) / h).toBeLessThan(0.95)
  })
})

describe('contour options', () => {
  const blob = async (extra: Partial<LayoutItem>, style: Record<string, unknown> = {}) => {
    clearRenderCache()
    const env = makeEnv()
    const base = env.engine as unknown as Record<string, unknown>
    env.engine = {
      ...base,
      async hist2d(r: { bins: [number, number] }) {
        const [bx, by] = r.bins
        const data = new Float32Array(bx * by)
        for (let iy = 0; iy < by; iy++)
          for (let ix = 0; ix < bx; ix++)
            data[iy * bx + ix] =
              200 * Math.exp(-(((ix - bx / 2) / 8) ** 2 + ((iy - by / 2) / 8) ** 2))
        return { nx: bx, ny: by, max: 200, count: 1000, data }
      },
    } as unknown as Engine
    const dots: number[] = []
    env.raster = {
      ...env.raster,
      async dots(a) {
        dots.push(a.points.length / 2)
        return 'data:image/png;base64,DOTS'
      },
    }
    const layout = layoutSheet(newLayout('l', 'L', DEFAULT_GROUP_ID))
    layout.style = { ...layout.style, ...style }
    layout.items = [
      item({
        id: 'c',
        kind: 'plot',
        sample: null,
        population: null,
        x_dim: { param: 'FSC-A', transform: lin },
        y_dim: { param: 'SSC-A', transform: lin },
        plotKind: 'contour',
        xRange: null,
        yRange: null,
        title: '',
        ...extra,
      }),
    ]
    const { svg } = await renderPage(env, layout, 's1')
    return { svg, dots }
  }
  const lines = (svg: string) =>
    (svg.match(/fill="none" stroke="[^"]+" stroke-width="[\d.]+" stroke-linecap="round"/g) ?? [])
      .length

  it('draws as many lines as levels, from the page style or the plot', async () => {
    expect(lines((await blob({})).svg)).toBe(9)
    expect(lines((await blob({ contourLevels: 4 } as Partial<LayoutItem>)).svg)).toBe(4)
    expect(lines((await blob({}, { contourLevels: 14 })).svg)).toBe(14)
    expect(
      lines((await blob({ contourLevels: 6 } as Partial<LayoutItem>, { contourLevels: 14 })).svg),
    ).toBe(6)
  })
  it('line width, colour by level and fill follow the options', async () => {
    const plain = (await blob({})).svg
    expect(plain).toContain('stroke-width="1"')
    expect(plain).not.toContain('fill-rule="evenodd"')
    const o = (
      await blob({
        contourWidth: 2.5,
        contourColorBy: 'level',
        contourFill: true,
      } as Partial<LayoutItem>)
    ).svg
    expect(o).toContain('stroke-width="2.5"')
    expect(new Set(o.match(/stroke="rgb\([^"]+\)"/g)).size).toBe(9)
    expect((o.match(/fill-rule="evenodd"/g) ?? []).length).toBe(9)
  })
  it('outliers are dots below the lowest level and can be switched off', async () => {
    const on = await blob({})
    expect(on.dots.length).toBe(1)
    expect(on.svg).toContain('DOTS')
    const off = await blob({ contourOutliers: false } as Partial<LayoutItem>)
    expect(off.dots.length).toBe(0)
    expect(off.svg).not.toContain('DOTS')
  })
  it('smoothing changes the lines', async () => {
    const a = (await blob({ contourSmooth: 0 } as Partial<LayoutItem>)).svg
    const b = (await blob({ contourSmooth: 4 } as Partial<LayoutItem>)).svg
    expect(a).not.toEqual(b)
  })
})

describe('off-scale edge piles', () => {
  it('pile events are not drawn and do not set the colour range or contour levels', async () => {
    clearRenderCache()
    const env = makeEnv()
    const base = env.engine as unknown as Record<string, unknown>
    env.engine = {
      ...base,
      // A clamping scale: everything below 0 lands on 0, everything above 1 on 1.
      async convert(_t: unknown, vals: number[]) {
        return vals.map((v) => Math.min(1, Math.max(0, v)))
      },
      async axisInfo() {
        return { default_range: [0, 1], ticks: [] }
      },
      async hist2d(r: { bins: [number, number] }) {
        const [bx, by] = r.bins
        const data = new Float32Array(bx * by).fill(1)
        for (let iy = 0; iy < by; iy++) data[iy * bx] = 5000 // the pile in the first column
        data[(by >> 1) * bx + (bx >> 1)] = 40
        return { nx: bx, ny: by, max: 5000, count: 0, data }
      },
      async points() {
        return { n: 2, total: 2, data: Float32Array.of(0, 0.5, 0.5, 0.5) }
      },
    } as unknown as Engine
    const seen: { counts: number[]; scaleMax?: number | undefined; points: number[] }[] = []
    env.raster = {
      ...env.raster,
      async density(a) {
        seen.push({
          counts: Array.from(a.counts),
          scaleMax: a.scaleMax,
          points: [...(a.points ?? [])],
        })
        return 'data:image/png;base64,X'
      },
    }
    const layout = layoutSheet(newLayout('l', 'L', DEFAULT_GROUP_ID))
    const mk = (id: string, plotKind: 'density' | 'contour') =>
      item({
        id,
        kind: 'plot',
        sample: null,
        population: null,
        x_dim: { param: 'CD3', transform: logicle },
        y_dim: { param: 'SSC-A', transform: logicle },
        plotKind,
        xRange: null,
        yRange: null,
        title: '',
      })
    layout.items = [mk('a', 'density'), mk('b', 'contour')]
    const { svg } = await renderPage(env, layout, 's1')
    const d = seen[0]
    expect(d).toBeDefined()
    // The pile column is capped to its neighbour; the scale ignores it; the pile event is dropped.
    expect(Math.max(...(d?.counts ?? []))).toBeLessThan(5000)
    expect(d?.scaleMax ?? 0).toBeLessThan(100)
    expect(d?.points).toEqual([0.5, 0.5])
    // Contour lines: none run along the left frame edge (no ring around the pile).
    const box = plotBoxOf(300, 240, layout.style, false)
    const xs = [...svg.matchAll(/M([\d.]+) [\d.]+L([\d.]+) [\d.]+/g)].flatMap((m) => [
      Number(m[1]),
      Number(m[2]),
    ])
    expect(xs.length).toBeGreaterThan(0)
    expect(xs.filter((x) => x < box.x + box.w * 0.03).length).toBe(0)
  })
})

describe('file resolution', () => {
  it('raster layers are drawn at >= 300 ppi at the printed size, and PNG pages are not upscaled', async () => {
    clearRenderCache()
    const env = makeEnv()
    const sizes: number[] = []
    let pngScale = 0
    env.raster = {
      ...env.raster,
      async density(a) {
        sizes.push(a.outW)
        return 'data:image/png;base64,X'
      },
      async svgToPng(_svg, _w, _h, scale) {
        pngScale = scale
        return new Blob([new Uint8Array(8)])
      },
    }
    const layout = layoutSheet(newLayout('l', 'L', DEFAULT_GROUP_ID))
    layout.items = [
      item({
        id: 'a',
        kind: 'plot',
        sample: null,
        population: null,
        x_dim: { param: 'FSC-A', transform: lin },
        y_dim: { param: 'SSC-A', transform: lin },
        plotKind: 'density',
        xRange: null,
        yRange: null,
        title: '',
      }),
    ]
    const box = plotBoxOf(300, 240, layout.style, false)
    await exportPng(env, layout, 's1')
    expect(pngScale * 72).toBeCloseTo(300)
    expect(sizes[0]).toBeGreaterThanOrEqual(Math.floor((box.w * 300) / 72))
    await exportSvg(env, layout, 's1', 600)
    expect(sizes[1]).toBeGreaterThanOrEqual(Math.floor((box.w * 600) / 72))
  })
  it('identical rasters are stored once in an SVG file', () => {
    const img = (x: number) =>
      `<image x="${x}" y="0" width="10" height="10" preserveAspectRatio="none" xlink:href="data:image/png;base64,QUJD"/>`
    const svg = `<svg xmlns="http://www.w3.org/2000/svg">${img(0)}${img(20)}</svg>`
    const out = dedupeImages(svg)
    expect(out.match(/QUJD/g)?.length).toBe(1)
    expect(out.match(/<use /g)?.length).toBe(2)
  })
})

describe('embedded fonts', () => {
  let ttf = new Uint8Array()
  beforeAll(async () => {
    // Node's fs, imported by name so the browser-typed package needs no Node typings.
    const fs = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as {
      readFileSync(p: URL): Uint8Array
    }
    ttf = new Uint8Array(
      fs.readFileSync(new URL('./fonts/LiberationSans-Regular.ttf', import.meta.url)),
    )
  })
  it('maps layout fonts to the embedded families', () => {
    expect(fontKind('Helvetica, Arial, sans-serif')).toBe('sans')
    expect(fontKind("Times, 'Times New Roman', serif")).toBe('serif')
    expect(fontKind("Courier, 'Courier New', monospace")).toBe('mono')
  })
  it('subsets a TrueType font to the characters used, keeping glyph ids', () => {
    const sub = subsetTtf(ttf, 'CD3+ 51.8%')
    expect(sub.length).toBeLessThan(ttf.length * 0.25)
    const ids = glyphIds(sub, [0x43, 0x5a]) // C (used), Z (not used)
    expect(ids.get(0x43)).toBe(glyphIds(ttf, [0x43]).get(0x43))
    // The glyph of a used character keeps its outline; an unused one is empty.
    const dv = new DataView(sub.buffer)
    const n = dv.getUint16(4)
    let loca = 0
    for (let i = 0; i < n; i++) {
      const at = 12 + i * 16
      if (String.fromCharCode(...sub.subarray(at, at + 4)) === 'loca') loca = dv.getUint32(at + 8)
    }
    const len = (g: number) => dv.getUint32(loca + (g + 1) * 4) - dv.getUint32(loca + g * 4)
    expect(len(ids.get(0x43) as number)).toBeGreaterThan(0)
    expect(len(ids.get(0x5a) as number)).toBe(0)
  })
  it('an exported SVG carries the subset font and names it first; text stays text', async () => {
    setFontBytes('sans', false, ttf)
    setFontBytes('sans', true, ttf)
    const svg = await embedSvgFonts(
      '<svg xmlns="http://www.w3.org/2000/svg"><g font-family="Helvetica, Arial, sans-serif"><text font-weight="bold">CD3+</text></g></svg>',
    )
    expect(svg).toContain(
      '@font-face{font-family:FSSans;font-weight:normal;src:url(data:font/ttf;base64,',
    )
    expect(svg).toContain('font-weight:bold')
    expect(svg).toContain('font-family="FSSans, Helvetica, Arial, sans-serif"')
    expect(svg).toContain('>CD3+</text>')
  })
})

describe('saturation piles', () => {
  it('flags an edge column far denser than its neighbour, not a smooth edge', () => {
    const nx = 10
    const data = new Float32Array(nx * nx).fill(10)
    for (let iy = 0; iy < nx; iy++) data[iy * nx + nx - 1] = 500
    const e = saturatedEdges(data, nx, nx)
    expect(e.x.clampedHigh).toBe(true)
    expect(e.x.clampedLow).toBe(false)
    expect(e.y.clampedLow).toBe(false)
  })
})

describe('tailored gates', () => {
  const page = (style: Partial<LayoutSheet['style']> = {}): LayoutSheet => {
    const l = newLayout('lt', 'T', DEFAULT_GROUP_ID)
    return {
      ...l,
      style: { ...l.style, ...style },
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
          id: 'b',
          kind: 'table',
          y: 300,
          h: 60,
          sample: null,
          populations: [null, 'g1'],
          stats: ['count'],
          param: null,
          fontSize: 8,
        }),
      ],
    }
  }
  const tailoredEnv = () => {
    const env = makeEnv()
    reduce(env.doc, {
      type: 'tailorGate',
      groupId: DEFAULT_GROUP_ID,
      sampleId: 's1',
      gateId: 'g1',
      shape: { kind: 'rect', x: [60000, 150000], y: [10000, 90000] },
    })
    return env
  }
  it('mark the gate label and the table population with † and add one footnote', async () => {
    clearRenderCache()
    const { svg } = await renderPage(tailoredEnv(), page(), 's1')
    expect(svg).toContain('Lymphs†')
    expect(svg.match(/Gate tailored for this sample/g)).toHaveLength(1)
  })
  it('can be turned off, and an untailored sample has no mark', async () => {
    clearRenderCache()
    const off = await renderPage(tailoredEnv(), page({ markTailored: false }), 's1')
    expect(off.svg).not.toContain('†')
    clearRenderCache()
    const plain = await renderPage(makeEnv(), page(), 's1')
    expect(plain.svg).not.toContain('†')
  })
})
