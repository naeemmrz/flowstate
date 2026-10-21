import type { ParamInfo } from '@flowstate/schemas'
import type { GroupDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  bestFactor,
  type GatingPreset,
  matchChannels,
  type PresetChannel,
  parsePreset,
  presetGates,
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

describe('bestFactor', () => {
  // Deterministic two-peak sample (negative and positive population) on a log scale.
  const sample = (k: number) => {
    const out: number[] = []
    let s = 1
    const rnd = () => {
      s = (s * 16807) % 2147483647
      return s / 2147483647
    }
    for (let i = 0; i < 6000; i++) {
      const g = Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd())
      const centre = i % 3 === 0 ? 4 : 2.3
      out.push(k * 10 ** (centre + 0.18 * g))
    }
    return out
  }
  const log10 = (v: number) => Math.log10(Math.max(v, 1e-3))
  const ref = referenceHist(sample(1).map(log10))
  if (!ref) throw new Error('no reference')
  const edges = Array.from(
    { length: ref.bins.length + 1 },
    (_, i) => 10 ** (ref.lo + ((ref.hi - ref.lo) * i) / ref.bins.length),
  )
  it('finds a voltage change as a multiplicative factor', () => {
    for (const k of [0.5, 1, 1.6, 2.5]) {
      const r = bestFactor(sample(k), edges, ref.bins)
      expect(Math.abs(Math.log(r.factor / k))).toBeLessThan(0.05)
      expect(r.quality).toBeGreaterThan(0.9)
    }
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
})
