import type { Engine } from '@flowstate/engine'
import type { ParamInfo, Shape } from '@flowstate/schemas'
import type { GroupDoc, SampleDoc, WorkspaceDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { reexpressShape } from './convert'
import { FAR } from './lib'
import {
  applyPreset,
  capturePreset,
  cofactorOf,
  compWarning,
  decide,
  estimateFactor,
  existingPresetGates,
  type GatingPreset,
  matchChannels,
  mergeProjectPresets,
  missingChannels,
  type PresetChannel,
  parsePreset,
  presetGates,
  REF_BINS,
  referenceHist,
  refPopulations,
} from './presets'

const param = (
  name: string,
  stain: string | null,
  kind: ParamInfo['kind'] = 'fluor',
): ParamInfo => ({
  index: 1,
  name,
  stain,
  range: 262144,
  kind,
  min: 0,
  max: 262144,
  p01: 0,
  p99: 1000,
  log_decoded: false,
})
const chan = (
  p: string,
  marker: string,
  stain: string | null = null,
  kind: ParamInfo['kind'] = 'fluor',
): PresetChannel => ({
  param: p,
  stain,
  kind,
  marker,
  transform: { type: 'linear' },
})

describe('matchChannels', () => {
  it('matches markers by stain, synonyms and scatter by name', () => {
    const channels = [
      chan('FSC-A', 'FSC-A', null, 'scatter'),
      chan('SSC-A', 'SSC-A', null, 'scatter'),
      chan('BV510-A', 'Live/Dead', 'LD Aqua'),
      chan('FITC-A', 'CD3', 'CD3'),
      chan('BV605-A', 'CD4', 'CD4'),
      chan('PE-A', 'CD25', 'CD25'),
      chan('APC-A', 'CD127', 'CD127'),
    ]
    const params = [
      param('FSC-A', null, 'scatter'),
      param('SSC-A', null, 'scatter'),
      param('V500-A', 'Zombie Aqua'),
      param('BUV395-A', 'CD3 BUV395'),
      param('BV421-A', 'CD45'),
      param('PerCP-A', 'hu CD4'),
      param('PE-Cy7-A', 'IL2RA'),
      param('BV711-A', 'CD127'),
      param('Time', null, 'time'),
    ]
    expect(matchChannels(channels, params)).toEqual({
      'FSC-A': 'FSC-A',
      'SSC-A': 'SSC-A',
      'BV510-A': 'V500-A',
      'FITC-A': 'BUV395-A',
      'BV605-A': 'PerCP-A',
      'PE-A': 'PE-Cy7-A',
      'APC-A': 'BV711-A',
    })
  })
  it('never matches CD4 to CD45, and leaves a channel open when another marker now sits on it', () => {
    const m = matchChannels(
      [chan('FITC-A', 'CD4', 'CD4')],
      [param('FITC-A', 'CD8'), param('PE-A', 'CD45')],
    )
    expect(m['FITC-A']).toBeNull()
  })
  it('falls back to the same detector when the files have no stain names', () => {
    expect(matchChannels([chan('PE-A', 'CD25')], [param('PE-A', null)])['PE-A']).toBe('PE-A')
  })
})

describe('estimateFactor', () => {
  // Deterministic generator of a bimodal marker channel (negative population with electronic noise
  // plus a 14% bright population), as raw values multiplied by the factor `k`.
  const rng = (seed: number) => {
    let s = seed
    return () => {
      s = (s * 16807) % 2147483647
      return s / 2147483647
    }
  }
  const gauss = (r: () => number) =>
    Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r())
  const bimodal = (k: number, seed = 1, n = 12000, pos = 0.14) => {
    const r = rng(seed)
    const out: number[] = []
    for (let i = 0; i < n; i++) {
      const bright = r() < pos
      const v = bright
        ? 10 ** (4.1 + 0.2 * gauss(r))
        : 10 ** (2.4 + 0.25 * gauss(r)) + 80 * gauss(r)
      out.push(k * v)
    }
    return out
  }
  const unimodal = (k: number, seed = 5, n = 12000) => {
    const r = rng(seed)
    return Array.from({ length: n }, () => k * (60000 + 9000 * gauss(r)))
  }
  const C = cofactorOf(262144)
  const ref = referenceHist(bimodal(1, 1), C)
  const refScatter = referenceHist(unimodal(1), C)
  if (!ref || !refScatter) throw new Error('no reference')

  it('bins over a fixed wide window, whatever the channel', () => {
    expect(ref.bins).toHaveLength(REF_BINS)
    expect(REF_BINS).toBeGreaterThanOrEqual(256)
    expect(ref.bins.reduce((a, b) => a + b, 0)).toBeGreaterThan(0.99)
  })
  it('recovers a brightness factor on a bimodal marker, or says unclear, never the wrong way', () => {
    for (const k of [0.25, 0.4, 0.6, 0.8, 1.0, 2.0]) {
      const d = decide(estimateFactor(bimodal(k, 2), ref))
      if (d.status === 'unclear') continue
      expect(Math.abs(Math.log(d.factor / k))).toBeLessThan(Math.log(1.1))
    }
  })
  it('actually finds the factor in the tester cases', () => {
    for (const k of [0.25, 0.4, 0.6, 0.8, 2.0]) {
      const d = decide(estimateFactor(bimodal(k, 2), ref))
      expect(d.status).toBe('moved')
      expect(Math.abs(Math.log(d.factor / k))).toBeLessThan(Math.log(1.1))
    }
  })
  it('follows the bright population when the negative one does not scale (spill, noise)', () => {
    for (const k of [0.25, 0.4, 0.6, 2.0]) {
      const r = rng(21)
      const raw = bimodal(k, 7).map((v) => (v > 3000 * k ? v : 280 + 150 * gauss(r)))
      const d = decide(estimateFactor(raw, ref))
      expect(d.status).toBe('moved')
      expect(Math.abs(Math.log(d.factor / k))).toBeLessThan(Math.log(1.1))
    }
  })
  it('finds a unimodal scatter channel at ×1.3', () => {
    const d = decide(estimateFactor(unimodal(1.3, 6), refScatter))
    expect(d.status).toBe('moved')
    expect(Math.abs(Math.log(d.factor / 1.3))).toBeLessThan(Math.log(1.1))
  })
  it('calls the same panel of another donor already lined up, with no noise factors', () => {
    for (const seed of [3, 4, 9]) {
      const d = decide(estimateFactor(bimodal(1, seed, 12000, 0.12 + (seed % 3) * 0.01), ref))
      expect(d.status).toBe('unchanged')
      expect(d.factor).toBe(1)
    }
    expect(decide(estimateFactor(unimodal(1, 8), refScatter)).status).toBe('unchanged')
  })
  it('does not call a different distribution a factor', () => {
    const r = rng(11)
    const flat = Array.from({ length: 8000 }, () => 20000 * r())
    expect(decide(estimateFactor(flat, ref)).status).toBe('unclear')
  })
  it('never reports a factor at the limit as a confident move', () => {
    const d = decide(estimateFactor(bimodal(30, 2), ref))
    expect(d.status).not.toBe('moved')
  })
})

describe('reexpressShape at the scale floor', () => {
  // A log scale (floor at scale 0, top at 1, 4 decades) and an asinh scale, as fake engine conversions.
  const log = { type: 'log', decades: 4, top: 262144 } as const
  const asinh = { type: 'asinh', cofactor: 150 } as const
  const fwd = (t: { type: string }, v: number) =>
    t.type === 'log'
      ? Math.max(0, Math.min(1, Math.log10(Math.max(v, 1e-9) / 262144) / 4 + 1))
      : Math.asinh(v / 150)
  const inv = (t: { type: string }, s: number) =>
    t.type === 'log' ? 262144 * 10 ** ((s - 1) * 4) : 150 * Math.sinh(s)
  const engine = {
    convert: async (t: { type: string }, values: number[], inverse: boolean) =>
      values.map((v) => (inverse ? inv(t, v) : fwd(t, v))),
  } as unknown as Engine

  it('opens a bound at the log floor instead of fixing it at a positive raw value', async () => {
    const shape: Shape = { kind: 'rect', x: [0, 0.6], y: [0.2, 1] }
    const out = await reexpressShape(engine, shape, 0, log, asinh)
    expect(out.kind).toBe('rect')
    if (out.kind !== 'rect') return
    expect(out.x[0]).toBeNull()
    expect(out.x[1]).toBeCloseTo(Math.asinh(inv(log, 0.6) / 150), 6)
    // The other axis is unchanged by an axis-0 conversion, except that its top bound is not touched.
    expect(out.y).toEqual([0.2, 1])
    const range = await reexpressShape(engine, { kind: 'range', x: [0.05, 1] }, 0, log, asinh)
    expect(range.kind === 'range' && range.x[1]).toBeNull()
    expect(range.kind === 'range' && range.x[0]).toBeCloseTo(Math.asinh(inv(log, 0.05) / 150), 6)
  })
  it('sends polygon vertices at the floor far out', async () => {
    const poly: Shape = {
      kind: 'polygon',
      points: [
        [0, 0.1],
        [0, 0.5],
        [0.4, 0.5],
        [0.4, 0.1],
      ],
    }
    const out = await reexpressShape(engine, poly, 0, log, asinh)
    if (out.kind !== 'polygon') throw new Error('polygon expected')
    expect(out.points[0]?.[0]).toBe(-FAR)
    expect(out.points[1]?.[0]).toBe(-FAR)
    expect(out.points[2]?.[0]).toBeGreaterThan(0)
  })
  it('keeps the gate open when it comes back', async () => {
    const shape: Shape = { kind: 'rect', x: [0, 0.6], y: [null, null] }
    const there = await reexpressShape(engine, shape, 0, log, asinh)
    const back = await reexpressShape(engine, there, 0, asinh, log)
    expect(back.kind === 'rect' && back.x[0]).toBeNull()
    expect(back.kind === 'rect' && back.x[1]).toBeCloseTo(0.6, 6)
  })
})

describe('preset gates', () => {
  const group: GroupDoc = {
    id: 'g',
    name: 'G',
    views: {},
    tailored: {},
    gateOrder: ['cd4', 'lym', 'sing', 'clus', 'in', 'both'],
    gates: {
      lym: {
        id: 'lym',
        name: 'Lymphocytes',
        parent: null,
        dims: [],
        shape: { kind: 'polygon', points: [] },
      },
      sing: {
        id: 'sing',
        name: 'Singlets',
        parent: 'lym',
        dims: [],
        shape: { kind: 'polygon', points: [] },
      },
      cd4: {
        id: 'cd4',
        name: 'CD4',
        parent: 'sing',
        dims: [],
        shape: { kind: 'polygon', points: [] },
      },
      clus: {
        id: 'clus',
        name: 'Cluster 1',
        parent: 'sing',
        dims: [],
        shape: { kind: 'polygon', points: [] },
        stepId: 'run',
      },
      in: {
        id: 'in',
        name: 'Inside',
        parent: 'clus',
        dims: [],
        shape: { kind: 'polygon', points: [] },
      },
      both: {
        id: 'both',
        name: 'Both',
        parent: 'sing',
        dims: [],
        shape: { kind: 'boolean', op: 'and', operands: ['cd4', 'clus'] },
      },
    },
  }
  it('keeps parents before children and leaves analysis gates out', () => {
    const r = presetGates(group, undefined, null)
    expect(r.gates.map((g) => g.id)).toEqual(['lym', 'sing', 'cd4'])
    expect(r.dropped.sort()).toEqual(['Both', 'Cluster 1', 'Inside'])
  })
  it('saves only a subtree when asked', () => {
    expect(presetGates(group, undefined, 'sing').gates.map((g) => g.id)).toEqual(['sing', 'cd4'])
  })
  it('estimates each channel in the population it is first gated in', () => {
    const d = (p: string) => ({ param: p, transform: { type: 'linear' as const } })
    const refs = refPopulations([
      { parent: null, dims: [d('FSC-A'), d('SSC-A')] },
      { parent: 'lym', dims: [d('FSC-A'), d('FSC-H')] },
    ])
    expect([...refs]).toEqual([
      ['FSC-A', null],
      ['SSC-A', null],
      ['FSC-H', 'lym'],
    ])
  })
})

describe('parsePreset', () => {
  const preset: GatingPreset = {
    format: 'flowstate-gating-preset',
    version: 1,
    id: 'x',
    name: 'Tregs',
    created: '2026-10-21T00:00:00Z',
    channels: [chan('FSC-A', 'FSC-A', null, 'scatter')],
    gates: [
      {
        id: 'a',
        name: 'Cells',
        parent: null,
        dims: [{ param: 'FSC-A', transform: { type: 'linear' } }],
        shape: { kind: 'range', x: [1, 2] },
      },
    ],
    views: {},
  }
  it('reads its own files with a fresh id', () => {
    const p = parsePreset(JSON.stringify(preset), () => 'new')
    expect(p.id).toBe('new')
    expect(p.gates).toEqual(preset.gates)
  })
  it('refuses other files with a clear message', () => {
    expect(() => parsePreset('{}', () => 'n')).toThrow(/not a FlowState gating preset/)
    expect(() => parsePreset('nope', () => 'n')).toThrow(/not JSON/)
    expect(() => parsePreset(JSON.stringify({ ...preset, version: 9 }), () => 'n')).toThrow(/newer/)
    const broken = { ...preset, gates: [{ ...preset.gates[0], parent: 'missing' }] }
    expect(() => parsePreset(JSON.stringify(broken), () => 'n')).toThrow(/damaged/)
  })
  it('names the problem in a damaged file', () => {
    const g0 = preset.gates[0] as GatingPreset['gates'][number]
    const read = (p: unknown) => () => parsePreset(JSON.stringify(p), () => 'n')
    const two = [{ ...g0, id: 'b', name: 'Live', parent: 'gone' }]
    expect(read({ ...preset, gates: [g0, ...two] })).toThrow(
      "gate 'Live' refers to a missing parent",
    )
    expect(read({ ...preset, gates: [g0, { ...g0, id: 'c', name: ' ' }] })).toThrow(
      'gate 2 has no name',
    )
    expect(read({ ...preset, gates: [{ ...g0, name: 'CD3', shape: { kind: 'rect' } }] })).toThrow(
      "gate 'CD3' has an invalid shape",
    )
  })
  it('rejects empty or duplicate markers naming the channel, and ignores unused channels', () => {
    const read = (p: unknown) => () => parsePreset(JSON.stringify(p), () => 'n')
    const fsc = preset.channels[0] as PresetChannel
    expect(read({ ...preset, channels: [{ ...fsc, marker: '' }] })).toThrow(
      "channel 'FSC-A' has no marker name",
    )
    const g0 = preset.gates[0] as GatingPreset['gates'][number]
    const ssc = { ...fsc, param: 'SSC-A', marker: 'fsc-a' }
    const both = {
      ...preset,
      channels: [fsc, ssc],
      gates: [{ ...g0, dims: [g0.dims[0], { param: 'SSC-A', transform: { type: 'linear' } }] }],
    }
    expect(read(both)).toThrow("'FSC-A' and 'SSC-A' have the same marker")
    const unused = { ...preset, channels: [fsc, { ...fsc, param: 'PE-A', marker: 'CD25' }] }
    expect(parsePreset(JSON.stringify(unused), () => 'n').channels.map((c) => c.param)).toEqual([
      'FSC-A',
    ])
  })
})

describe('apply and capture with a document', () => {
  const info = (name: string, stain: string | null, kind: ParamInfo['kind'] = 'fluor') =>
    param(name, stain, kind)
  const sample = (id: string, params: ParamInfo[], compensationId: string | null): SampleDoc =>
    ({
      id,
      name: id,
      nEvents: 1000,
      params,
      keywords: {},
      spillover: null,
      fcsKey: id,
      groupId: 'g',
      compensationId,
      transforms: {},
      tags: {},
    }) as SampleDoc
  const lin = { type: 'linear' } as const
  const gate = (id: string, name: string, parent: string | null, p: string) => ({
    id,
    name,
    parent,
    dims: [{ param: p, transform: lin }],
    shape: { kind: 'range' as const, x: [100, 1000] as [number, number] },
  })
  const s1 = sample('s1', [info('LD-A', 'Live'), info('PE-A', 'CD25')], 'm')
  const s2 = sample('s2', [info('LD-A', 'Live')], null)
  const group: GroupDoc = {
    id: 'g',
    name: 'G',
    views: {},
    tailored: { s1: { b: { kind: 'range', x: [5, 6] } } },
    gateOrder: ['a', 'b'],
    gates: { a: gate('a', 'Live', null, 'LD-A'), b: gate('b', 'CD25+', 'a', 'PE-A') },
  }
  const doc = {
    samples: { s1, s2 },
    groups: { g: group },
    transformDefaults: {},
    compensations: {
      m: { id: 'm', name: 'Acq', spec: { detectors: ['LD-A', 'PE-A'], values: [1, 0, 0, 1] } },
    },
  } as unknown as WorkspaceDoc
  const mk = (tailored: boolean) =>
    capturePreset({
      engine: null,
      engineId: null,
      doc,
      sample: s1,
      group,
      name: 'T',
      top: null,
      markers: {},
      tailored,
      makeId: () => 'id',
    })

  it('saves the group gates, or the sample edited ones, with compensation per channel', async () => {
    const g = await mk(false)
    expect(g.gates.find((x) => x.id === 'b')?.shape).toEqual({ kind: 'range', x: [100, 1000] })
    const t = await mk(true)
    expect(t.gates.find((x) => x.id === 'b')?.shape).toEqual({ kind: 'range', x: [5, 6] })
    expect(g.channels.map((c) => c.comp)).toEqual([
      { on: true, name: 'Acq' },
      { on: true, name: 'Acq' },
    ])
  })
  it('warns when compensation differs and lists samples lacking a channel', async () => {
    const p = await mk(false)
    const pe = p.channels.find((c) => c.param === 'PE-A') as PresetChannel
    const s3 = sample('s3', [info('PE-A', 'CD25')], null)
    expect(compWarning(doc, s3, pe, 'PE-A')).toMatch(
      /Saved on compensated data \(Acq\); s3 is not compensated/,
    )
    expect(compWarning(doc, s1, pe, 'PE-A')).toBeNull()
    expect(missingChannels(s2, { 'LD-A': 'LD-A', 'PE-A': 'PE-A', x: null })).toEqual(['PE-A'])
  })
  it('says why a channel was not checked and why gates were left out', async () => {
    const p = await mk(false)
    const withRef = {
      ...p,
      channels: p.channels.map((c) => ({
        ...c,
        ref: referenceHist(
          Array.from({ length: 500 }, (_, i) => 100 + i),
          cofactorOf(262144),
        ) as { c: number; bins: number[] },
      })),
    }
    const engine = {
      points: async (o: { x: { param: string } }) => ({
        data: o.x.param === 'LD-A' ? new Float32Array(0) : new Float32Array(2000).fill(300),
      }),
      convert: async (_t: unknown, v: number[]) => v,
    } as unknown as Engine
    const r = await applyPreset({
      engine,
      engineId: 'e',
      doc,
      sample: s1,
      group: { ...group, gates: {}, gateOrder: [], tailored: {} },
      preset: withRef,
      mapping: { 'LD-A': 'LD-A', 'PE-A': 'PE-A' },
      parent: null,
      adjust: true,
      makeId: (() => {
        let n = 0
        return () => `n${n++}`
      })(),
    })
    const live = r.channels.find((c) => c.marker === 'Live')
    expect(live?.status).toBe('not-checked')
    expect(live?.note).toBe('All events has 0 events here (fewer than 200)')
    const left = await applyPreset({
      engine: null,
      engineId: null,
      doc,
      sample: s1,
      group,
      preset: p,
      mapping: { 'LD-A': null, 'PE-A': 'PE-A' },
      parent: null,
      adjust: false,
      makeId: () => 'x',
    })
    expect(left.dropped).toEqual([
      { name: 'Live', why: 'no channel for Live' },
      { name: 'CD25+', why: 'its parent Live was left out' },
    ])
    expect(left.channels.find((c) => c.marker === 'Live')?.status).toBe('left-out')
  })
})

describe('mergeProjectPresets', () => {
  const mk = (id: string, name: string): GatingPreset => ({
    format: 'flowstate-gating-preset',
    version: 1,
    id,
    name,
    created: '2026-01-01',
    channels: [],
    gates: [],
    views: {},
  })
  it('skips the same id, renames a clashing name, adds the rest', () => {
    const lib = [mk('1', 'T cells'), mk('2', 'B cells')]
    const r = mergeProjectPresets(
      lib,
      [mk('1', 'T cells renamed'), mk('3', 'b cells'), mk('4', 'NK'), { junk: true }, null],
      'Study A',
    )
    expect(r.added).toBe(2)
    expect(r.presets.map((p) => p.name)).toEqual([
      'B cells',
      'b cells (from Study A)',
      'NK',
      'T cells',
    ])
    expect(r.presets.find((p) => p.id === '1')?.name).toBe('T cells')
    // merging again changes nothing
    expect(
      mergeProjectPresets(r.presets, [mk('3', 'b cells'), mk('4', 'NK')], 'Study A').added,
    ).toBe(0)
  })
  it('ignores a non-list', () => {
    expect(mergeProjectPresets([mk('1', 'A')], 'x', 'P').added).toBe(0)
  })
})

describe('existingPresetGates', () => {
  const g = (id: string, name: string, parent: string | null) => ({ id, name, parent })
  it('finds preset gates that already exist under the same parent, by name', () => {
    const preset = {
      gates: [g('p1', 'Cells', null), g('p2', 'Singlets', 'p1'), g('p3', 'Live', 'p2')],
    }
    const have = {
      a: g('a', 'cells', null),
      b: g('b', 'Singlets', 'a'),
      c: g('c', 'Other', null),
    }
    const r = existingPresetGates(preset, have as never, null)
    expect(r.names).toEqual(['Cells', 'Singlets'])
    expect(r.roots).toEqual(['a'])
    expect(existingPresetGates(preset, have as never, 'c').names).toEqual([])
  })
})
