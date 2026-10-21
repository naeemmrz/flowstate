import type { GateDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import {
  buildSpec,
  cleanOptions,
  clusterGates,
  defaultOptions,
  dendrogramSegments,
  estimateSeconds,
  type FormState,
  formatDuration,
  frequencies,
  hac,
  heatMatrix,
  heatValueToT,
  minmaxColumns,
  niceTicks,
  rdbu,
  simplifyPath,
  uniqueName,
  validateForm,
  zscoreColumns,
} from './lib'

const form = (over: Partial<FormState> = {}): FormState => ({
  kind: 'umap',
  name: 'UMAP 1',
  inputs: [{ sampleId: 's1', population: null }],
  params: [
    { param: 'CD3', transform: { type: 'asinh', cofactor: 5 } },
    { param: 'CD4', transform: { type: 'asinh', cofactor: 5 } },
  ],
  allEvents: false,
  maxEvents: 50_000,
  seed: 42,
  options: defaultOptions('umap'),
  ...over,
})

describe('request building', () => {
  it('drops unset options and clamps numbers', () => {
    // values are passed through (never silently clamped); optionErrors blocks bad ones
    expect(cleanOptions('umap', { n_neighbors: 15, min_dist: 5, epochs: undefined })).toEqual({
      n_neighbors: 15,
      min_dist: 5,
    })
    expect(cleanOptions('flowsom', { metaclusters: 1, consensus: true })).toEqual({
      metaclusters: 1,
      consensus: true,
    })
  })
  it('builds an engine-ready spec', () => {
    const spec = buildSpec(form({ name: '  UMAP 3 ', allEvents: true }))
    expect(spec.name).toBe('UMAP 3')
    expect(spec.maxEventsPerSample).toBeNull()
    expect(spec.options).toMatchObject({ n_neighbors: 15, min_dist: 0.1 })
    expect(spec.seed).toBe(42)
  })
  it('validates the form', () => {
    expect(validateForm(form())).toEqual([])
    expect(validateForm(form({ inputs: [] }))).toContain('Choose at least one sample.')
    expect(validateForm(form({ params: [] })).length).toBeGreaterThan(0)
    expect(validateForm(form({ maxEvents: 5 }))).toContain(
      'Downsample to at least 100 events per sample.',
    )
    expect(
      validateForm(
        form({ kind: 'pca', params: form().params.slice(0, 1), options: { components: 1 } }),
      ),
    ).toEqual([])
  })
  it('numbers names uniquely', () => {
    expect(uniqueName('UMAP', ['UMAP 1', 'UMAP 2', 'x'])).toBe('UMAP 3')
    expect(uniqueName('UMAP', [])).toBe('UMAP 1')
  })
  it('estimates grow with size and format sensibly', () => {
    const [a] = estimateSeconds('umap', 10_000, 10)
    const [b] = estimateSeconds('umap', 100_000, 10)
    expect(b).toBeGreaterThan(a)
    expect(formatDuration(1500)).toBe('1.5 s')
    expect(formatDuration(125_000)).toBe('2 min 5 s')
    expect(formatDuration(undefined)).toBe('-')
  })
})

describe('heatmap scaling', () => {
  const m = [1, 10, 2, 20, 3, 30] // 3 rows x 2 cols
  it('z-scores each marker column', () => {
    const z = zscoreColumns(m, 3, 2)
    expect(z[0]).toBeCloseTo(-1)
    expect(z[2]).toBeCloseTo(0)
    expect(z[4]).toBeCloseTo(1)
    expect(z[1]).toBeCloseTo(-1)
  })
  it('treats constant columns as zero', () => {
    expect(zscoreColumns([5, 5, 5], 3, 1)).toEqual([0, 0, 0])
    expect(minmaxColumns([5, 5, 5], 3, 1)).toEqual([0, 0, 0])
  })
  it('min-max scales to 0..1 and maps to colour positions', () => {
    const s = minmaxColumns(m, 3, 2)
    expect(s[0]).toBe(0)
    expect(s[4]).toBe(1)
    expect(heatValueToT(0, 'minmax')).toBe(-1)
    expect(heatValueToT(1, 'minmax')).toBe(1)
    expect(heatValueToT(5, 'zscore')).toBe(1)
    expect(heatValueToT(-10, 'mem')).toBe(-1)
  })
  it('uses MEM scores unscaled', () => {
    expect(heatMatrix(m, [1, 2, 3, 4, 5, 6], 3, 2, 'mem')).toEqual([1, 2, 3, 4, 5, 6])
  })
  it('rdbu is blue to red through white', () => {
    expect(rdbu(-1)).toBe('rgb(5,48,97)')
    expect(rdbu(0)).toBe('rgb(247,247,247)')
    expect(rdbu(1)).toBe('rgb(103,0,31)')
    expect(rdbu(Number.NaN)).toBe('rgb(247,247,247)')
  })
})

describe('hierarchical ordering', () => {
  // rows 0,2 are close; row 1 and 3 are close; the two pairs are far apart
  const m = [0, 0, 10, 10, 0.2, 0.1, 10.2, 9.9]
  it('keeps similar rows adjacent', () => {
    const h = hac(m, 4, 2)
    const pos = (r: number) => h.order.indexOf(r)
    expect(Math.abs(pos(0) - pos(2))).toBe(1)
    expect(Math.abs(pos(1) - pos(3))).toBe(1)
    expect(h.merges).toHaveLength(3)
    expect(h.merges[2]?.height).toBeGreaterThan(h.merges[0]?.height ?? 0)
    expect([...h.order].sort()).toEqual([0, 1, 2, 3])
  })
  it('handles tiny inputs', () => {
    expect(hac([], 0, 2).order).toEqual([])
    expect(hac([1, 2], 1, 2).order).toEqual([0])
  })
  it('lays out a dendrogram with root height 1', () => {
    const h = hac(m, 4, 2)
    const segs = dendrogramSegments(h)
    expect(segs).toHaveLength(9)
    expect(Math.max(...segs.map((s) => Math.max(s.x1, s.x2)))).toBeCloseTo(1)
    expect(Math.min(...segs.map((s) => Math.min(s.x1, s.x2)))).toBe(0)
  })
})

describe('cluster gates', () => {
  let n = 0
  const makeId = () => `g${++n}`
  it('creates one range gate per cluster named after the run', () => {
    const { add, update } = clusterGates({
      column: 'FlowSOM 1',
      runName: 'FlowSOM 1',
      n: 3,
      parent: 'cells',
      existing: [],
      makeId,
      unit: 'Metacluster',
    })
    expect(update).toEqual([])
    expect(add.map((g) => g.name)).toEqual([
      'FlowSOM 1 · Metacluster 1',
      'FlowSOM 1 · Metacluster 2',
      'FlowSOM 1 · Metacluster 3',
    ])
    expect(add[1]?.shape).toEqual({ kind: 'range', x: [1.5, 2.5] })
    expect(add[1]?.dims).toEqual([{ param: 'FlowSOM 1', transform: { type: 'linear' } }])
    expect(add.every((g) => g.parent === 'cells')).toBe(true)
  })
  it('is idempotent: a second call reuses existing gates and honours `only`', () => {
    const first = clusterGates({
      column: 'K 2',
      runName: 'K 2',
      n: 3,
      parent: null,
      existing: [],
      makeId,
    })
    const renamed = { ...(first.add[0] as GateDoc), name: 'my T cells' }
    const again = clusterGates({
      column: 'K 2',
      runName: 'K 2',
      n: 3,
      parent: null,
      existing: [renamed, ...first.add.slice(1)],
      makeId,
    })
    expect(again.add).toEqual([])
    expect(again.update.map((g) => [g.id, g.name])).toEqual([[renamed.id, 'K 2 · Cluster 1']])
    expect(again.ids).toEqual(first.ids)
    const one = clusterGates({
      column: 'K 2',
      runName: 'K 2',
      n: 3,
      parent: 'other',
      existing: first.add,
      makeId,
      only: [2],
    })
    expect(one.add.map((g) => g.name)).toEqual(['K 2 · Cluster 2'])
  })
})

describe('misc helpers', () => {
  it('simplifies a lasso path', () => {
    const line: [number, number][] = Array.from({ length: 50 }, (_, i) => [i, i * 0.001])
    expect(simplifyPath(line, 0.5)).toHaveLength(2)
    const corner: [number, number][] = [
      [0, 0],
      [5, 0],
      [10, 0],
      [10, 5],
      [10, 10],
    ]
    expect(simplifyPath(corner, 0.5)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ])
  })
  it('turns counts into frequencies', () => {
    expect(
      frequencies([
        [1, 3],
        [0, 0],
      ]),
    ).toEqual([
      [0.25, 0.75],
      [0, 0],
    ])
  })
  it('picks round ticks', () => {
    expect(niceTicks(0, 10, 5)).toEqual([0, 2, 4, 6, 8, 10])
    expect(niceTicks(-1, 1, 4)).toContain(0)
  })
})
