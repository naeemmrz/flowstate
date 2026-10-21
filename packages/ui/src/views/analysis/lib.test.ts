import type { GateDoc } from '@flowstate/state'
import { describe, expect, it } from 'vitest'
import { fittedRange } from '../gating/lib'
import {
  addMerge,
  analysisTransform,
  buildSpec,
  cellText,
  cleanOptions,
  clusterGates,
  defaultOptions,
  defaultRunSamples,
  dendrogramSegments,
  engineMessage,
  estimateSeconds,
  type FormState,
  formatDuration,
  formatRange,
  frequencies,
  hac,
  heatMatrix,
  heatValueToT,
  memLabel,
  minmaxColumns,
  niceTicks,
  parseSeed,
  perSampleCap,
  populationAt,
  progressStage,
  rdbu,
  seedError,
  sharedPopulations,
  similarPairs,
  simplifyPath,
  tinyClusters,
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
    expect(validateForm(form({ maxEvents: 5 }))).toContain('Events in total: At least 100 events.')
    expect(
      validateForm(form({ kind: 'kmeans', options: defaultOptions('kmeans'), maxEvents: -100 }))[0],
    ).toBe('Events per sample: Enter a positive whole number.')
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

describe('beta round 2 fixes', () => {
  it('formats durations without "1 min 60 s"', () => {
    expect(formatDuration(59_960)).toBe('1 min 0 s')
    expect(formatDuration(119_600)).toBe('2 min 0 s')
    expect(formatDuration(59_940)).toBe('59.9 s')
    expect(formatDuration(999.6)).toBe('1.0 s')
    expect(formatDuration(450)).toBe('450 ms')
    expect(formatDuration(3_725_000)).toBe('1 h 2 min')
    for (let ms = 0; ms < 200_000; ms += 37)
      expect(formatDuration(ms)).not.toMatch(/60 s|60\.0 s|1000 ms/)
  })
  it('caps estimates at a day', () => {
    expect(formatRange([2, 5])).toBe('2 s to 5 s')
    expect(formatRange([4000, 9000])).toBe('67 min to 3 h')
    expect(formatRange([40_000, 200_000])).toBe('11 h to > 1 day')
    expect(formatRange([1e7, 2e7])).toBe('> 1 day')
  })
  it('includes perplexity in the t-SNE estimate', () => {
    const a = estimateSeconds('tsne', 20_000, 15, { perplexity: 30, iterations: 1000 })
    const b = estimateSeconds('tsne', 20_000, 15, { perplexity: 300, iterations: 1000 })
    expect(a[0] <= 102 && 102 <= a[1]).toBe(true)
    expect(b[0]).toBeGreaterThan(a[0] * 5)
  })
  it('validates the seed: integer 0..2^32-1, empty = 42', () => {
    expect(parseSeed('')).toBe(42)
    expect(seedError(parseSeed(''))).toBeUndefined()
    expect(seedError(parseSeed('4294967295'))).toBeUndefined()
    for (const t of ['-1', '1e20', '1.5', 'abc', '4294967296'])
      expect(seedError(parseSeed(t))).toBeTruthy()
    expect(validateForm(form({ seed: -1 }))[0]).toMatch(/^Seed:/)
  })
  it('requires whole epochs', () => {
    expect(validateForm(form({ options: { ...defaultOptions('umap'), epochs: 12.5 } }))[0]).toMatch(
      /Epochs: Use a whole number/,
    )
  })
  it('caps embedding events in total, split across samples', () => {
    const two = [
      { sampleId: 's1', population: null },
      { sampleId: 's2', population: null },
    ]
    expect(perSampleCap('umap', 50_000, 2)).toBe(25_000)
    expect(perSampleCap('kmeans', 50_000, 2)).toBe(50_000)
    expect(buildSpec(form({ inputs: two })).maxEventsPerSample).toBe(25_000)
  })
  it('hides raw deserialisation errors', () => {
    expect(engineMessage('invalid value: integer `-1`, expected u64 at line 1 column 80')).toMatch(
      /could not read these settings/,
    )
    expect(engineMessage('Perplexity must be between 2 and 99 for 300 events.')).toMatch(
      /^Perplexity/,
    )
  })
  it('defaults analysis features to asinh / linear', () => {
    expect(analysisTransform({ kind: 'fluor' })).toEqual({ type: 'asinh', cofactor: 150 })
    expect(analysisTransform({ kind: 'mass' })).toEqual({ type: 'asinh', cofactor: 5 })
    expect(analysisTransform({ kind: 'scatter' })).toEqual({ type: 'linear' })
  })
  it('names progress stages', () => {
    expect(progressStage('phenograph', 0.1)).toBe('Finding neighbours')
    expect(progressStage('phenograph', 0.7)).toBe('Jaccard graph')
    expect(progressStage('phenograph', 0.9)).toBe('Louvain communities')
    expect(progressStage('tsne', 0.05)).toBe('Affinities')
    expect(progressStage('tsne', 0.5)).toBe('Iterations')
    expect(progressStage('flowsom', 1)).toBe('Finishing…')
    expect(progressStage('flowsom', 0.96)).toBe('Labelling all events')
    expect(progressStage('kmeans', 0.99)).toBe('Cluster medians and MEM')
    expect(progressStage('umap', 0.05)).toBe('Finding neighbours')
    expect(progressStage('umap', 0.5)).toBe('Epochs')
  })
  it('finds near-empty clusters and skips them in gates', () => {
    expect(tinyClusters([10_000, 5, 20_000, 0])).toEqual([2, 4])
    let k = 0
    const plan = clusterGates({
      column: 'FlowSOM 1',
      runName: 'FlowSOM 1',
      n: 4,
      parent: null,
      existing: [],
      makeId: () => `g${k++}`,
      stepId: 'run1',
      skip: [2, 4],
    })
    expect(plan.add.map((g) => g.name)).toEqual(['FlowSOM 1 · Cluster 1', 'FlowSOM 1 · Cluster 3'])
    expect(plan.add.every((g) => g.stepId === 'run1')).toBe(true)
  })
  it('never re-attaches gates of another run with the same name', () => {
    const old: GateDoc = {
      id: 'old',
      name: 'k 1 · Cluster 1',
      parent: null,
      dims: [{ param: 'k 1', transform: { type: 'linear' } }],
      shape: { kind: 'range', x: [0.5, 1.5] },
      stepId: 'run-old',
    }
    const plan = clusterGates({
      column: 'k 1',
      runName: 'k 1',
      n: 1,
      parent: null,
      existing: [old],
      makeId: () => 'new',
      stepId: 'run-new',
    })
    expect(plan.ids).toEqual(['new'])
    expect(plan.add[0]?.name).toBe('k 1 · Cluster 1 (2)')
  })
  it('fits derived parameter axes to their data, negatives included', () => {
    const sample = {
      params: [
        { name: 'UMAP 1_1', kind: 'other', range: 15, min: -12, max: 15, p01: -11, p99: 14 },
      ],
    } as unknown as Parameters<typeof fittedRange>[0]
    const r = fittedRange(sample, { param: 'UMAP 1_1', transform: { type: 'linear' } })
    expect(r?.[0]).toBeCloseTo(-13.35)
    expect(r?.[1]).toBeCloseTo(16.35)
  })

  it('writes cytoMEM-style labels and cell values', () => {
    const markers = ['BUV395-A · CD3', 'CD4', 'BV421-A · CD8', 'CD19']
    expect(memLabel([9.6, -6.7, 8.2, 1.4], markers)).toBe('▲ CD3+10 CD8+8 CD19+1 ▼ CD4-7')
    expect(memLabel([9.6, -6.7, 8.2, 1.4], markers, 2)).toBe('▲ CD3+10 CD8+8 ▼ CD4-7')
    expect(memLabel([0.4, -1.2, 0, 0], markers)).toBe('▲ None ▼ CD4-1')
    expect(memLabel([0.4, 0.2, 0, 0], markers)).toBe('▲ None ▼ None')
    expect(cellText(7.6, 'mem')).toBe('+8')
    expect(cellText(-0.04, 'zscore')).toBe('-0.0')
    expect(cellText(0.456, 'minmax')).toBe('.46')
  })

  it('joins overlapping merge groups and finds near-identical clusters', () => {
    expect(addMerge([], [4, 2])).toEqual([[2, 4]])
    expect(addMerge([[2, 4]], [4, 7])).toEqual([[2, 4, 7]])
    expect(addMerge([[2, 4]], [5, 6])).toEqual([
      [2, 4],
      [5, 6],
    ])
    expect(addMerge([], [3])).toEqual([])
    // clusters 1 and 3 differ only a little in the first marker; 2 and 4 are far from everything
    const med = [5, 0, 0, 0, 8, 8, 4.2, 0, 0, 0, 9, -6, 0, 8, 0]
    expect(similarPairs(med, 5, 3, [10, 10, 10, 10, 10])).toEqual([[1, 3]])
    expect(similarPairs(med, 5, 3, [10, 10, 0, 10, 10])).toEqual([])
  })
})

describe('run form defaults', () => {
  const gate = (id: string, name: string, parent: string | null): GateDoc => ({
    id,
    name,
    parent,
    dims: [{ param: 'X', transform: { type: 'linear' } }],
    shape: { kind: 'range', x: [0, 1] },
  })
  const group = (id: string, name: string, gates: GateDoc[], controls = false) => ({
    id,
    name,
    gates: Object.fromEntries(gates.map((g) => [g.id, g])),
    gateOrder: gates.map((g) => g.id),
    views: {},
    tailored: {},
    ...(controls ? { controls } : {}),
  })
  const sample = (id: string, groupId: string) => ({ id, groupId }) as never
  const doc = {
    groups: {
      comp: group('comp', 'Comp', [], true),
      u: group('u', 'Unstim', [gate('u1', 'Cells', null), gate('u2', 'CD3+', 'u1')]),
      s: group('s', 'Stim', [gate('s1', 'Cells', null), gate('s2', 'CD3+', 's1')]),
      o: group('o', 'Other', [gate('o1', 'Cells', null)]),
    },
    groupOrder: ['comp', 'u', 's', 'o'],
    samples: {
      c1: sample('c1', 'comp'),
      a: sample('a', 'u'),
      b: sample('b', 's'),
      c: sample('c', 'o'),
    },
    sampleOrder: ['c1', 'a', 'b', 'c'],
  }
  it('starts from the current group, never from the controls', () => {
    expect(defaultRunSamples(doc, 's')).toEqual(['b'])
    expect(defaultRunSamples(doc, 'comp')).toEqual(['a'])
    expect(defaultRunSamples(doc, null)).toEqual(['a'])
  })
  it('matches populations by path across groups', () => {
    const opts = sharedPopulations(doc, ['a', 'b', 'c'])
    expect(opts.map((o) => o.label)).toEqual(['All events', '/Cells', '/Cells/CD3+'])
    expect(opts[2]?.missing).toEqual(['Other'])
    expect(populationAt(doc, 'b', ['Cells', 'CD3+'])).toBe('s2')
    expect(populationAt(doc, 'c', ['Cells', 'CD3+'])).toBeUndefined()
    expect(populationAt(doc, 'c', [])).toBeNull()
  })
})
