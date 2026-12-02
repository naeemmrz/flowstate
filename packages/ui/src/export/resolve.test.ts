import { newWorkspace, type WorkspaceDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  itemParams,
  MISSING_ATTR,
  MISSING_POP,
  mapItemParams,
  missingIn,
  resolveItem,
  stainMaps,
} from './resolve'
import { clipPolygon } from './tile'

const g = (id: string, name: string, parent: string | null) =>
  ({ id, name, parent, dims: [], shape: { kind: 'range', x: [0, 1] } }) as never

function doc(): WorkspaceDoc {
  const d = newWorkspace()
  const group = (id: string, name: string, gates: Record<string, never>) => {
    d.groups[id] = { id, name, gates, gateOrder: Object.keys(gates), views: {}, tailored: {} }
    d.groupOrder.push(id)
  }
  group('U', 'Unstim', {
    uc: g('uc', 'Cells', null),
    u4: g('u4', 'CD4', 'uc'),
    u8: g('u8', 'CD8', 'uc'),
  })
  group('S', 'Stim', { sc: g('sc', 'Cells', null), s4: g('s4', 'CD4', 'sc') })
  d.samples.u1 = { id: 'u1', groupId: 'U' } as never
  d.samples.s1 = { id: 's1', groupId: 'S' } as never
  return d
}
const base = { x: 0, y: 0, w: 100, h: 100 }
const dim = { param: 'FSC-A', transform: { type: 'linear' as const } }

describe('layout items across groups', () => {
  it('an overlay of Unstim vs Stim resolves each series by path', () => {
    const r = resolveItem(
      doc(),
      { groupId: 'U' },
      {
        ...base,
        id: 'o',
        kind: 'overlay',
        x_dim: dim,
        xRange: null,
        title: null,
        series: [
          { sample: 'u1', population: 'u4', color: '#000', label: null },
          { sample: 's1', population: 'u4', color: '#E69F00', label: null },
          { sample: 's1', population: 'u8', color: '#56B4E9', label: null },
        ],
      },
      'u1',
    )
    expect(r.item.kind === 'overlay' && r.item.series.map((s) => s.population)).toEqual([
      'u4',
      's4',
    ])
    expect(r.missing).toEqual(['No population /Cells/CD8 in group Stim'])
  })

  it('plots and table rows of a group without the population say so', () => {
    const d = doc()
    const plot = resolveItem(
      d,
      { groupId: 'U' },
      {
        ...base,
        id: 'p',
        kind: 'plot',
        sample: null,
        population: 'u8',
        x_dim: dim,
        y_dim: null,
        plotKind: 'histogram',
        xRange: null,
        yRange: null,
        title: null,
      },
      's1',
    )
    expect(plot.missing).toEqual(['No population /Cells/CD8 in group Stim'])
    const table = resolveItem(
      d,
      { groupId: 'U' },
      {
        ...base,
        id: 't',
        kind: 'table',
        sample: null,
        populations: [null, 'u4', 'u8'],
        stats: ['count'],
        param: null,
        fontSize: 8,
      },
      's1',
    )
    expect(table.item.kind === 'table' && table.item.populations).toEqual([
      null,
      's4',
      `${MISSING_POP}No population /Cells/CD8 in group Stim`,
    ])
    expect(missingIn(`<g ${MISSING_ATTR}="No population /A &amp; B in group S">`)).toEqual([
      'No population /A & B in group S',
    ])
  })
})

describe('gate outlines in files', () => {
  it('open polygons are clipped to the box margin, the inside unchanged', () => {
    const far = 1e9
    const out = clipPolygon(
      [
        [10, 10],
        [far, 10],
        [far, far],
        [10, far],
      ],
      -100,
      -100,
      300,
      300,
    )
    expect(Math.max(...out.flat().map(Math.abs))).toBeLessThanOrEqual(300)
    expect(out).toContainEqual([10, 10])
    expect(out).toContainEqual([300, 10])
    expect(out).toContainEqual([10, 300])
  })
})

describe('layout items on a mapped sample', () => {
  const sample = (paramMap?: Record<string, string>) =>
    ({
      id: 'p',
      name: 'panel',
      params: [{ name: 'BUV395-A' }, { name: 'BUV496-A' }],
      ...(paramMap ? { paramMap } : {}),
    }) as never
  const plot = {
    ...base,
    id: 'q',
    kind: 'plot' as const,
    sample: null,
    population: null,
    x_dim: { ...dim, param: 'CD3' },
    y_dim: { ...dim, param: 'CD4' },
    plotKind: 'density' as const,
    xRange: null,
    yRange: null,
    title: null,
  }
  it('draws a plot on the sample\u2019s mapped channels', () => {
    const d = { samples: { p: sample({ CD3: 'BUV395-A', CD4: 'BUV496-A' }) } }
    const r = mapItemParams(d, plot, 'p')
    expect(r.missing).toEqual([])
    expect(r.item).toMatchObject({ x_dim: { param: 'BUV395-A' }, y_dim: { param: 'BUV496-A' } })
  })
  it('lists a parameter the sample cannot read as a problem, never drawing it silently', () => {
    const d = { samples: { p: sample({ CD3: 'BUV395-A' }) } }
    const r = mapItemParams(d, plot, 'p')
    expect(r.missing).toHaveLength(1)
    expect(r.missing[0]).toContain("no parameter 'CD4'")
  })
  it('keeps native parameters and drops overlay series that lack the axis', () => {
    const d = { samples: { p: sample() } }
    const same = { ...plot, x_dim: { ...dim, param: 'BUV395-A' }, y_dim: null }
    expect(mapItemParams(d, same, 'p')).toEqual({ item: same, missing: [] })
    const ov = {
      ...base,
      id: 'o',
      kind: 'overlay' as const,
      x_dim: { ...dim, param: 'CD3' },
      xRange: null,
      title: null,
      series: [{ sample: null, population: null, color: '#000', label: null }],
    }
    const r = mapItemParams(d, ov as never, 'p')
    expect(r.item).toMatchObject({ series: [] })
    expect(r.missing).toHaveLength(1)
  })
  it('maps the statistic parameter of a table item', () => {
    const d = { samples: { p: sample({ CD3: 'BUV395-A' }) } }
    const t = { ...base, id: 't', kind: 'table' as const, sample: null, param: 'CD3' }
    expect(mapItemParams(d, t as never, 'p').item).toMatchObject({ param: 'BUV395-A' })
  })
})

describe('channels read by stain name', () => {
  const ref = { id: 'r', groupId: 'G', name: 'ref', params: [{ name: 'CD3', stain: 'CD3' }] }
  const other = {
    id: 'x',
    groupId: 'G',
    name: 'other',
    params: [
      { name: 'FSC-A', stain: 'FSC-A' },
      { name: 'PE-Cy7-A', stain: 'CD3' },
      { name: 'PacBlu-A', stain: 'CD4' },
    ],
  }
  const gate = (id: string, params: string[]) =>
    ({ id, name: id, parent: null, dims: params.map((param) => ({ param })) }) as never
  const docOf = (x: object = other) =>
    ({
      samples: { r: ref, x },
      sampleOrder: ['r', 'x'],
      groups: { G: { gates: { t: gate('t', ['CD3', 'FSC-A']) } } },
    }) as never as Pick<WorkspaceDoc, 'samples' | 'groups' | 'sampleOrder'>
  it('maps a gate or axis parameter the sample lacks to its one channel stained with it', () => {
    const d = docOf()
    const r = stainMaps(d, ['x'], ['CD4'])
    expect(r.matched).toEqual({ CD3: 'PE-Cy7-A', CD4: 'PacBlu-A' })
    expect(r.doc.samples.x?.paramMap).toEqual({ CD3: 'PE-Cy7-A', CD4: 'PacBlu-A' })
    // the stored doc is not touched
    expect(d.samples.x?.paramMap).toBeUndefined()
  })
  it('keeps an existing channel map and leaves a doc with nothing to match unchanged', () => {
    const mapped = { ...other, paramMap: { CD3: 'PacBlu-A' } }
    const r = stainMaps(docOf(mapped), ['x'], [])
    expect(r.matched).toEqual({})
    expect(r.doc.samples.x?.paramMap).toEqual({ CD3: 'PacBlu-A' })
    const d = docOf()
    expect(stainMaps(d, ['r'], ['CD3']).doc).toBe(d)
  })
  it('does not guess when the stain is on several channels', () => {
    const twice = {
      ...other,
      params: [...other.params, { name: 'BV421-A', stain: 'CD3' }],
    }
    expect(stainMaps(docOf(twice), ['x'], []).matched).toEqual({})
  })
  it('lists the parameters an item reads', () => {
    const t = { ...base, id: 't', kind: 'table' as const, sample: null, param: 'CD3' }
    expect(itemParams(t as never)).toEqual(['CD3'])
  })
})
