import type { CompSpec, Gate, SampleInfo, TransformSpec } from '@flowstate/schemas'
import type { GateDoc } from '@flowstate/state'
import { beforeAll, describe, expect, it } from 'vitest'
import { quadShapes } from '../views/gating/lib'
import { groupQuadrants } from '../wsp/convert'
import type { ImportedWorkspace } from '../wsp/types'
import { biexAsLogicle, type ConvertFn, gatesToExport, gatingMl, xmlId } from './gatingml'

// node APIs, loaded at run time (the ui package has no node types)
const node = (m: string) => import(/* @vite-ignore */ ['node', m].join(':'))
const { existsSync, mkdirSync, readFileSync, writeFileSync } = (await node('fs')) as {
  existsSync(p: string): boolean
  mkdirSync(p: string, o: { recursive: boolean }): void
  readFileSync(p: string): Uint8Array<ArrayBuffer>
  writeFileSync(p: string, data: string): void
}
const path = (await node('path')) as {
  join(...p: string[]): string
  resolve(...p: string[]): string
  dirname(p: string): string
  basename(p: string): string
  relative(from: string, to: string): string
}
const { fileURLToPath } = (await node('url')) as { fileURLToPath(u: string): string }
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } })
  .process.env

const LOGICLE: TransformSpec = { type: 'logicle', t: 262144, w: 0.5, m: 4.5, a: 0 }
const LIN: TransformSpec = { type: 'linear' }
const dim = (param: string, transform: TransformSpec = LIN) => ({ param, transform })
const gate = (g: Partial<GateDoc> & Pick<GateDoc, 'id' | 'shape'>): GateDoc => ({
  name: g.id,
  parent: null,
  dims: [],
  ...g,
})
const xml = async (gates: GateDoc[], comp: Parameters<typeof gatingMl>[0]['comp'] = null) =>
  (await gatingMl({ gates, comp })).xml

describe('Gating-ML export', () => {
  it('writes a rectangle with open sides left out, in flin space', async () => {
    const x = await xml([
      gate({
        id: 'Cells',
        dims: [dim('FSC-A'), dim('SSC-A')],
        shape: { kind: 'rect', x: [65536, null], y: [null, 131072] },
      }),
    ])
    expect(x).toContain('<gating:RectangleGate gating:id="Cells">')
    expect(x).toContain('<transforms:flin transforms:T="262144" transforms:A="0"/>')
    expect(x).toMatch(/<gating:dimension gating:min="0.25" gating:compensation-ref="uncompensated"/)
    expect(x).toMatch(/<gating:dimension gating:max="0.5" gating:compensation-ref/)
    expect(x).not.toContain('gating:max="0.25"')
  })

  it('writes a range as a one-dimensional rectangle on its logicle scale', async () => {
    const x = await xml([
      gate({ id: 'CD3+', dims: [dim('CD3', LOGICLE)], shape: { kind: 'range', x: [0.4, 0.9] } }),
    ])
    expect(x).toContain(
      '<transforms:logicle transforms:T="262144" transforms:W="0.5" transforms:M="4.5" transforms:A="0"/>',
    )
    expect(x.match(/<gating:dimension /g)).toHaveLength(1)
    expect(x).toContain('gating:min="0.4" gating:max="0.9"')
  })

  it('writes polygons vertex by vertex with their parent', async () => {
    const x = await xml([
      gate({ id: 'A', dims: [dim('FSC-A'), dim('SSC-A')], shape: { kind: 'range', x: [0, 1] } }),
      gate({
        id: 'B',
        parent: 'A',
        dims: [dim('CD3', LOGICLE), dim('CD4', LOGICLE)],
        shape: {
          kind: 'polygon',
          points: [
            [0.1, 0.2],
            [0.5, 0.2],
            [0.3, 0.7],
          ],
        },
      }),
    ])
    expect(x).toContain('<gating:PolygonGate gating:id="B" gating:parent_id="A">')
    expect(x.match(/<gating:vertex>/g)).toHaveLength(3)
    expect(x).toContain(
      '<gating:vertex><gating:coordinate data-type:value="0.3"/><gating:coordinate data-type:value="0.7"/></gating:vertex>',
    )
  })

  it('writes an ellipse as mean, covariance and distance² 1', async () => {
    const x = await xml([
      gate({
        id: 'E',
        dims: [dim('CD3', LOGICLE), dim('CD4', LOGICLE)],
        shape: { kind: 'ellipse', cx: 0.5, cy: 0.25, a: 0.2, b: 0.1, angle: 0 },
      }),
    ])
    expect(x).toContain(
      '<gating:mean><gating:coordinate data-type:value="0.5"/><gating:coordinate data-type:value="0.25"/></gating:mean>',
    )
    const entries = [...x.matchAll(/<gating:entry data-type:value="([^"]+)"/g)].map((m) =>
      Number(m[1]),
    )
    expect(entries[0]).toBeCloseTo(0.04, 15)
    expect(entries[1]).toBeCloseTo(0, 15)
    expect(entries[3]).toBeCloseTo(0.01, 15)
    expect(x).toContain('<gating:distanceSquare data-type:value="1"/>')
  })

  it('writes straight quadrants as one QuadrantGate, tilted ones as four polygons', async () => {
    const parts = quadShapes(0.5, 0.4, 0, 0)
    const quad = (tilt: boolean): GateDoc[] => {
      const s = tilt ? quadShapes(0.5, 0.4, 10, 0) : parts
      return (['ul', 'ur', 'll', 'lr'] as const).map((p) =>
        gate({
          id: `Q-${p}`,
          dims: [dim('CD3', LOGICLE), dim('CD4', LOGICLE)],
          shape: s[p],
          quadId: 'q',
          ...(tilt ? { quadTilt: { part: p, cx: 0.5, cy: 0.4, h: 10, v: 0 } } : {}),
        }),
      )
    }
    const x = await xml(quad(false))
    expect(x.match(/<gating:QuadrantGate /g)).toHaveLength(1)
    expect(x.match(/<gating:Quadrant /g)).toHaveLength(4)
    expect(x).toContain('<gating:value>0.5</gating:value>')
    expect(x).toContain('<gating:value>0.4</gating:value>')
    // upper-left: below 0.5 on x, above 0.4 on y (a location equal to the value counts as above)
    expect(x).toMatch(
      /<gating:Quadrant gating:id="Q-ul"><gating:position gating:divider_ref="[^"]+" gating:location="-0.5"\/><gating:position gating:divider_ref="[^"]+" gating:location="1.4"\/>/,
    )
    const t = await xml(quad(true))
    expect(t).not.toContain('QuadrantGate')
    expect(t.match(/<gating:PolygonGate /g)).toHaveLength(4)
  })

  it('writes and / or / not with complements', async () => {
    const r = (id: string) =>
      gate({ id, dims: [dim('CD3', LOGICLE)], shape: { kind: 'range', x: [0.5, null] } })
    const x = await xml([
      r('A'),
      r('B'),
      gate({ id: 'AB', shape: { kind: 'boolean', op: 'and', operands: ['A', 'B'] } }),
      gate({
        id: 'AnotB',
        shape: { kind: 'boolean', op: 'and', operands: ['A', 'B'], negate: [false, true] },
      }),
      gate({ id: 'AorB', shape: { kind: 'boolean', op: 'or', operands: ['A', 'B'] } }),
      gate({ id: 'notA', shape: { kind: 'boolean', op: 'not', operands: ['A'] } }),
    ])
    expect(x).toContain(
      '<gating:and><gating:gateReference gating:ref="A"/><gating:gateReference gating:ref="B"/></gating:and>',
    )
    expect(x).toContain(
      '<gating:gateReference gating:ref="B" gating:use-as-complement="true"/></gating:and>',
    )
    expect(x).toContain('<gating:or>')
    expect(x).toContain('<gating:not><gating:gateReference gating:ref="A"/></gating:not>')
  })

  it('makes XML-name ids from population names, with the path where names repeat', async () => {
    const r = (id: string, name: string, parent: string | null) =>
      gate({ id, name, parent, dims: [dim('X')], shape: { kind: 'range', x: [1, 2] } })
    const res = await gatingMl({
      gates: [
        r('1', 'CD4', null),
        r('2', 'IFNg+', '1'),
        r('3', 'CD8', null),
        r('4', 'IFNg+', '3'),
        r('5', 'A & "B"', null),
        r('6', '1st', null),
      ],
      comp: null,
    })
    expect(res.ids).toEqual({
      '1': 'CD4',
      '2': 'CD4.IFNg_pos',
      '3': 'CD8',
      '4': 'CD8.IFNg_pos',
      '5': 'A_B',
      '6': '_1st',
    })
    // the names themselves travel in custom_info
    expect(res.xml).toContain(
      '<gating:RectangleGate gating:id="A_B">\n    <data-type:custom_info><fs:name ref="A_B">A &amp; &quot;B&quot;</fs:name></data-type:custom_info>',
    )
    expect(res.xml).toContain('gating:id="CD8.IFNg_pos" gating:parent_id="CD8"')
    expect(res.xml).toContain('<fs:name ref="CD8.IFNg_pos">IFNg+</fs:name>')
    expect(xmlId('Q1: CD4+ IFNγ-')).toBe('Q1_CD4_pos_IFN_-')
    expect(xmlId('Lymphocytes')).toBe('Lymphocytes')
    expect(xmlId('-')).toBe('_-')
  })

  it('writes arcsinh as fasinh with M·ln10 = 8 so coordinates are exact', async () => {
    const x = await xml([
      gate({
        id: 'A',
        dims: [dim('CD45', { type: 'asinh', cofactor: 5 })],
        shape: { kind: 'range', x: [2, 6] },
      }),
    ])
    const m =
      /<transforms:fasinh transforms:T="([^"]+)" transforms:M="([^"]+)" transforms:A="0"/.exec(x)
    expect(m).not.toBeNull()
    const [T, M] = [Number(m?.[1]), Number(m?.[2])]
    expect(M * Math.LN10).toBe(8)
    expect(T / Math.sinh(M * Math.LN10)).toBe(5)
    expect(x).toContain('gating:min="0.25" gating:max="0.75"')
  })

  it('writes linear time in seconds and says which time step converts it back', async () => {
    const res = await gatingMl({
      gates: [
        gate({
          id: 'T',
          dims: [dim('Time'), dim('FSC-A')],
          shape: { kind: 'rect', x: [16384, 131072], y: [0, null] },
        }),
      ],
      comp: null,
      paramRange: (p) => (p === 'Time' ? 200000 : 262144),
      timeStep: (p) => (p === 'Time' ? 0.01 : undefined),
    })
    const t = /transforms:id="(flin[^"]*)"><transforms:flin transforms:T="([^"]+)"/g
    const tops = [...res.xml.matchAll(t)].map((m) => Number(m[2]))
    expect(tops).toHaveLength(2)
    expect(tops).toContain(262144)
    const secs = tops.find((v) => v !== 262144) as number
    expect(secs / 0.01).toBe(262144)
    expect(secs).toBeCloseTo(2621.44, 9)
    expect(res.xml).toContain(
      '<data-type:custom_info><fs:timestep param="Time" value="0.01"/></data-type:custom_info>',
    )
    // coordinates are the same fractions of the top in ticks or in seconds
    expect(res.xml).toContain('gating:min="0.0625" gating:max="0.5"')
    expect(res.notes).toEqual([])
  })

  it('writes log as flog with the same top and decades', async () => {
    const x = await xml([
      gate({
        id: 'A',
        dims: [dim('FL1', { type: 'log', decades: 4, top: 10000 })],
        shape: { kind: 'range', x: [0.5, null] },
      }),
    ])
    expect(x).toContain('<transforms:flog transforms:T="10000" transforms:M="4"/>')
    expect(x).toContain('gating:min="0.5"')
  })

  it('writes biex as logicle through raw values, and says so for curved shapes', async () => {
    const biex: TransformSpec = {
      type: 'biex',
      max_range: 262144,
      positive: 4.418,
      negative: 0,
      width: -10,
    }
    expect(biexAsLogicle(biex as Extract<TransformSpec, { type: 'biex' }>)).toEqual({
      type: 'logicle',
      t: 262144,
      w: 0.5,
      m: 4.418,
      a: 0,
    })
    const calls: [string, boolean][] = []
    // fake engine: biex raw = 1000 * scale, logicle scale = raw / 2000
    const convert: ConvertFn = async (t, vs, inverse) => {
      calls.push([t.type, inverse])
      return vs.map((v) => (t.type === 'biex' ? v * 1000 : v / 2000))
    }
    const res = await gatingMl({
      gates: [
        gate({ id: 'R', dims: [dim('CD3', biex)], shape: { kind: 'range', x: [0.5, 1] } }),
        gate({
          id: 'P',
          dims: [dim('CD3', biex), dim('CD4', biex)],
          shape: {
            kind: 'polygon',
            points: [
              [0, 0],
              [1, 0],
              [0, 1],
            ],
          },
        }),
      ],
      comp: null,
      convert,
    })
    expect(calls[0]).toEqual(['biex', true])
    expect(calls[1]).toEqual(['logicle', false])
    expect(res.xml).toContain('gating:min="0.25" gating:max="0.5"')
    expect(res.xml).not.toContain('transforms:biex')
    expect(res.xml.match(/<gating:vertex>/g)).toHaveLength(24)
    expect(res.notes).toEqual([expect.stringMatching(/^P: biexponential scale written as logicle/)])
  })

  it("refers to the file's matrix as FCS, to any other as a spectrumMatrix of detectors", async () => {
    const g = [
      gate({
        id: 'A',
        dims: [dim('FSC-A'), dim('FL1-A', LOGICLE)],
        shape: { kind: 'rect', x: [0, 1], y: [0, 1] },
      }),
    ]
    const spec: CompSpec = { detectors: ['FL1-A', 'FL2-A'], values: [1, 0.1, 0.02, 1] }
    const fcs = await xml(g, { spec, fromFile: true })
    expect(fcs).not.toContain('spectrumMatrix')
    expect(fcs).toMatch(
      /compensation-ref="FCS"[^>]*><data-type:fcs-dimension data-type:name="FL1-A"/,
    )
    expect(fcs).toMatch(
      /compensation-ref="uncompensated"[^>]*><data-type:fcs-dimension data-type:name="FSC-A"/,
    )
    const own = await xml(g, { spec, fromFile: false })
    expect(own).toContain('<transforms:spectrumMatrix transforms:id="FlowState-matrix">')
    expect(own).toContain(
      '<transforms:spectrum><transforms:coefficient transforms:value="1"/><transforms:coefficient transforms:value="0.1"/></transforms:spectrum>',
    )
    expect(own).toMatch(
      /compensation-ref="FlowState-matrix"[^>]*><data-type:fcs-dimension data-type:name="FL1-A"/,
    )
  })

  it('exports a gate with its subtree and the gates it depends on', () => {
    const r = (id: string, parent: string | null) =>
      gate({ id, parent, dims: [dim('X')], shape: { kind: 'range', x: [1, 2] } })
    const gates = [
      r('root', null),
      r('a', 'root'),
      r('a1', 'a'),
      r('b', 'root'),
      r('c', null),
      gate({
        id: 'bool',
        parent: 'a',
        shape: { kind: 'boolean', op: 'and', operands: ['a1', 'c'] },
      }),
    ]
    expect(gatesToExport(gates, 'a').map((g) => g.id)).toEqual(['root', 'a', 'a1', 'c', 'bool'])
    expect(gatesToExport(gates, null)).toBe(gates)
  })
})

// --- round trip through the importer (the engine's wasm build) ---

const here = path.dirname(fileURLToPath(String(import.meta.url)))
const repo = path.resolve(here, '../../../..')
const WASM = path.join(repo, 'packages/engine/wasm/flowstate_bg.wasm')
const WASM_JS = path.join(repo, 'packages/engine/wasm/flowstate.js')
const ICS = path.join(repo, 'demo/datasets/facs_ics')
/** Set to a folder to keep each exported file and its counts (for the FlowKit check). */
const OUT = env.FS_GML_OUT

interface Wasm {
  initSync: (m: { module: Uint8Array }) => unknown
  rpc: (method: string, json: string, bin: Uint8Array) => { json: string; free: () => void }
}
let wasm: Wasm
/** The engine's importer reads `fs:timestep` (built from this source; older builds take ticks). */
let timeAware = false
const call = <T>(method: string, req: unknown, bin = new Uint8Array()): T => {
  const out = wasm.rpc(method, JSON.stringify(req), bin)
  const v = JSON.parse(out.json) as T
  out.free()
  return v
}
const convert: ConvertFn = async (transform, values, inverse) =>
  call<{ values: number[] }>('convert', { transform, values, inverse }).values

function load(file: string): SampleInfo {
  return call<SampleInfo>('load_fcs', { name: path.basename(file) }, readFileSync(file))
}
const counts = (sample: string, gates: Gate[]) =>
  call<{ counts: Record<string, number> }>('evaluate', { sample, gates }).counts
const strip = (gates: GateDoc[]): Gate[] =>
  gates.map(({ id, name, parent, dims, shape }) => ({ id, name, parent, dims, shape }))

async function readsTimeStep(): Promise<boolean> {
  const res = await gatingMl({
    gates: [gate({ id: 't', dims: [dim('Time')], shape: { kind: 'range', x: [65536, null] } })],
    comp: null,
    timeStep: () => 0.5,
  })
  const imp = call<ImportedWorkspace>('parse_gatingml', {}, new TextEncoder().encode(res.xml))
  const s = imp.samples[0]?.gates[0]?.gate.shape
  return s?.kind === 'range' && s.x[0] === 65536
}

/**
 * Export `gates` for a loaded sample, import the file again and evaluate both on the sample:
 * every population must have the same count. Returns the counts (keyed by Gating-ML id).
 */
async function roundTrip(
  label: string,
  info: SampleInfo,
  fcsFile: string,
  gates: GateDoc[],
  comp: { spec: CompSpec; fromFile: boolean } | null,
): Promise<Record<string, number>> {
  call('set_compensation', { sample: info.id, comp: comp?.spec ?? null })
  const before = counts(info.id, strip(gates))
  const step = Number(
    Object.entries(info.keywords).find(([k]) => k.toUpperCase() === '$TIMESTEP')?.[1],
  )
  const opts = {
    gates,
    comp,
    paramRange: (p: string) => info.params.find((q) => q.name === p)?.range,
    convert,
    timeStep: (p: string) =>
      info.params.find((q) => q.name === p)?.kind === 'time' && step > 0 ? step : undefined,
  }
  // time in seconds needs an importer that reads FlowState's time step back (else: ticks)
  const res = await gatingMl(timeAware ? opts : { ...opts, timeStep: () => undefined })
  const forOthers = timeAware ? res : await gatingMl(opts)
  const imp = call<ImportedWorkspace>('parse_gatingml', {}, new TextEncoder().encode(res.xml))
  const back = imp.samples[0]
  expect(back).toBeDefined()
  // a parameter gated on two scales is reported (legal; the demo_pbmc gates do it on purpose)
  const warnings = imp.warnings.filter((w) => !w.includes('gated on different scales'))
  const expectedWarnings = comp?.fromFile ? [expect.stringContaining('compensation-ref="FCS"')] : []
  expect(warnings).toEqual(expectedWarnings)
  if (comp && !comp.fromFile) {
    expect(back?.compensation?.detectors).toEqual(comp.spec.detectors)
    expect(back?.compensation?.values).toEqual(comp.spec.values)
  }
  expect(back?.gates.length).toBe(gates.length)
  const after = counts(
    info.id,
    (back?.gates ?? []).map((g) => g.gate),
  )
  const want: Record<string, number> = {}
  const got: Record<string, number> = {}
  for (const g of gates) {
    const id = res.ids[g.id] as string
    want[id] = before[g.id] as number
    got[id] = after[id] as number
  }
  expect(got).toEqual(want)
  if (OUT) {
    mkdirSync(OUT, { recursive: true })
    writeFileSync(path.join(OUT, `${label}.xml`), forOthers.xml)
    writeFileSync(
      path.join(OUT, `${label}.json`),
      JSON.stringify(
        {
          fcs: path.relative(repo, fcsFile),
          total: info.n_events,
          counts: want,
          notes: forOthers.notes,
        },
        null,
        1,
      ),
    )
  }
  return want
}

describe.skipIf(!existsSync(WASM))('Gating-ML export read back by the importer', () => {
  beforeAll(async () => {
    wasm = (await import(/* @vite-ignore */ WASM_JS)) as Wasm
    wasm.initSync({ module: readFileSync(WASM) })
    timeAware = await readsTimeStep()
  })

  it('the importer reads names (and, when built with it, the time step) back', async () => {
    const res = await gatingMl({
      gates: [
        gate({ id: 'g', name: 'CD4+ T', dims: [dim('X')], shape: { kind: 'range', x: [1, 2] } }),
      ],
      comp: null,
    })
    const imp = call<ImportedWorkspace>('parse_gatingml', {}, new TextEncoder().encode(res.xml))
    // an engine built before names were read keeps the id
    expect(['CD4+ T', 'CD4_pos_T']).toContain(imp.samples[0]?.gates[0]?.gate.name)
  })

  it('every gate kind and scale on demo_pbmc gives identical counts', async () => {
    const file = path.join(repo, 'demo/demo_pbmc.fcs')
    const info = load(file)
    const byKind = (k: string) => info.params.filter((p) => p.kind === k)
    const [fsc, ssc] = byKind('scatter')
    const [f1, f2, f3] = byKind('fluor')
    expect(fsc && ssc && f1 && f2 && f3).toBeTruthy()
    if (!fsc || !ssc || !f1 || !f2 || !f3) return
    const lg = (p: typeof f1): TransformSpec => ({
      type: 'logicle',
      t: p.range,
      w: 0.5,
      m: 4.5,
      a: 0,
    })
    const as: TransformSpec = { type: 'asinh', cofactor: 150 }
    const lo: TransformSpec = { type: 'log', decades: 4.5, top: f3.range }
    const bx: TransformSpec = {
      type: 'biex',
      max_range: f1.range,
      positive: 4.418,
      negative: 0,
      width: -10,
    }
    const at = async (t: TransformSpec, p: typeof f1, q: number) =>
      (await convert(t, [p.p01 + (p.p99 - p.p01) * q], false))[0] as number
    const mid = async (t: TransformSpec, p: typeof f1) => at(t, p, 0.5)
    const gates: GateDoc[] = [
      gate({
        id: 'cells',
        name: 'Cells',
        dims: [dim(fsc.name), dim(ssc.name)],
        shape: {
          kind: 'polygon',
          points: [
            [fsc.p99 * 0.1, ssc.p01],
            [fsc.p99 * 0.95, ssc.p01],
            [fsc.p99 * 0.9, ssc.p99 * 0.7],
            [fsc.p99 * 0.2, ssc.p99 * 0.5],
          ],
        },
      }),
      gate({
        id: 'big',
        name: 'Big',
        parent: 'cells',
        dims: [dim(fsc.name)],
        shape: { kind: 'range', x: [fsc.p99 * 0.3, null] },
      }),
      gate({
        id: 'ell',
        name: 'Ellipse',
        parent: 'cells',
        dims: [dim(f1.name, lg(f1)), dim(f2.name, lg(f2))],
        shape: {
          kind: 'ellipse',
          cx: await mid(lg(f1), f1),
          cy: await mid(lg(f2), f2),
          a: 0.2,
          b: 0.08,
          angle: 0.6,
        },
      }),
      gate({
        id: 'ellasinh',
        name: 'Ellipse asinh',
        parent: 'cells',
        dims: [dim(f1.name, as), dim(fsc.name)],
        shape: {
          kind: 'ellipse',
          cx: await mid(as, f1),
          cy: fsc.p99 * 0.5,
          a: 2,
          b: fsc.p99 * 0.2,
          angle: 0,
        },
      }),
      gate({
        id: 'rasinh',
        name: 'Asinh rect',
        parent: 'cells',
        dims: [dim(f2.name, as), dim(f3.name, as)],
        shape: { kind: 'rect', x: [await mid(as, f2), null], y: [null, await mid(as, f3)] },
      }),
      gate({
        id: 'rlog',
        name: 'Log range',
        parent: 'cells',
        dims: [dim(f3.name, lo)],
        shape: { kind: 'range', x: [await at(lo, f3, 0.3), await at(lo, f3, 0.9)] },
      }),
      gate({
        id: 'rbiex',
        name: 'Biex rect',
        parent: 'cells',
        dims: [dim(f1.name, bx), dim(f2.name, lg(f2))],
        shape: { kind: 'rect', x: [await mid(bx, f1), null], y: [0.1, null] },
      }),
      ...(['ul', 'ur', 'll', 'lr'] as const).map((p) =>
        gate({
          id: `q${p}`,
          name: `Q ${p}`,
          parent: 'cells',
          dims: [dim(f1.name, lg(f1)), dim(f2.name, lg(f2))],
          shape: quadShapes(0.45, 0.4, 0, 0)[p],
          quadId: 'straight',
        }),
      ),
      ...(['ul', 'ur', 'll', 'lr'] as const).map((p) =>
        gate({
          id: `t${p}`,
          name: `T ${p}`,
          parent: 'big',
          dims: [dim(f2.name, lg(f2)), dim(f3.name, lg(f3))],
          shape: quadShapes(0.45, 0.4, 12, -8)[p],
          quadId: 'tilted',
          quadTilt: { part: p, cx: 0.45, cy: 0.4, h: 12, v: -8 },
        }),
      ),
      gate({
        id: 'and',
        name: 'Big and Q ur',
        parent: 'cells',
        shape: { kind: 'boolean', op: 'and', operands: ['big', 'qur'] },
      }),
      gate({
        id: 'andnot',
        name: 'Q ur not Ellipse',
        parent: 'cells',
        shape: { kind: 'boolean', op: 'and', operands: ['qur', 'ell'], negate: [false, true] },
      }),
      gate({
        id: 'or',
        name: 'Ellipse or T ul',
        parent: 'cells',
        shape: { kind: 'boolean', op: 'or', operands: ['ell', 'tul'] },
      }),
      gate({
        id: 'not',
        name: 'Not big',
        parent: 'cells',
        shape: { kind: 'boolean', op: 'not', operands: ['big'] },
      }),
      gate({
        id: 'child',
        name: 'Big',
        parent: 'qur',
        dims: [dim(ssc.name)],
        shape: { kind: 'range', x: [null, ssc.p99 * 0.4] },
      }),
    ]
    const comp = info.spillover ? { spec: info.spillover, fromFile: true } : null
    const c = await roundTrip('demo_pbmc', info, file, gates, comp)
    // the populations are not empty (so the comparison means something)
    expect(Object.values(c).filter((n) => n > 0).length).toBeGreaterThan(gates.length - 3)
    // a matrix of the user's own goes as a spectrumMatrix
    const own: CompSpec = info.spillover
      ? { ...info.spillover, values: info.spillover.values.map((v) => (v === 1 ? 1 : v * 1.1)) }
      : {
          detectors: [f1.name, f2.name, f3.name],
          values: [1, 0.12, 0.01, 0.05, 1, 0.2, 0, 0.03, 1],
        }
    const c2 = await roundTrip('demo_pbmc_own_matrix', info, file, gates, {
      spec: own,
      fromFile: false,
    })
    expect(c2).not.toEqual(c)
  })

  const fixtures = path.join(repo, 'fixtures')
  for (const [wsp, fcs] of [
    ['simple_diamond_example_quad_gate', 'test_data_diamond_01.fcs'],
    ['test_data_diamond_asinh_rect', 'test_data_diamond_01.fcs'],
    ['test_data_diamond_biex_rect', 'test_data_diamond_01.fcs'],
    ['single_ellipse_51_events', 'data_set_simple_line_100.fcs'],
  ] as const)
    it(`FlowJo workspace ${wsp} gives identical counts after export and import`, async () => {
      await wspRoundTrip(
        path.join(fixtures, 'wsp', `${wsp}.wsp`),
        [path.join(fixtures, 'fcs/small', fcs)],
        wsp,
        true,
      )
    })

  for (const wsp of ['8_color_ICS', '8_color_ICS_with_ellipse', '8_color_ICS_boolean_gate_testing'])
    it.skipIf(!existsSync(ICS))(
      `8-colour ICS (${wsp}) gives identical counts on every sample`,
      async () => {
        const files = [
          '101_DEN084Y5_15_E01_008_clean.fcs',
          '101_DEN084Y5_15_E03_009_clean.fcs',
          '101_DEN084Y5_15_E05_010_clean.fcs',
        ].map((f) => path.join(ICS, f))
        await wspRoundTrip(path.join(fixtures, 'wsp', `${wsp}.wsp`), files, wsp, false)
      },
      120_000,
    )
})

/** Each workspace sample's own gates (its tailored version), exported and read back. */
async function wspRoundTrip(wspFile: string, fcsFiles: string[], label: string, any: boolean) {
  const imp = call<ImportedWorkspace>('parse_wsp', {}, readFileSync(wspFile))
  let n = 0
  for (const file of fcsFiles) {
    const base = path.basename(file)
    const s =
      imp.samples.find((x) => x.uri?.endsWith(base) || x.name === base) ??
      (any ? imp.samples[0] : undefined)
    expect(s, `${base} in ${label}`).toBeDefined()
    if (!s || s.gates.length === 0) continue
    const info = load(file)
    const gates = s.gates.map((g) => ({ ...g.gate }) as GateDoc)
    groupQuadrants(gates, () => `quad${n++}`)
    const comp = s.compensation
      ? {
          spec: { detectors: s.compensation.detectors, values: s.compensation.values },
          fromFile: false,
        }
      : null
    const tag = fcsFiles.length > 1 ? `${label}_${base.replace(/\.fcs$/, '')}` : label
    const c = await roundTrip(tag, info, file, gates, comp)
    expect(Object.values(c).some((v) => v > 0)).toBe(true)
    call('unload_sample', { sample: info.id })
  }
}
