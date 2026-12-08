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
  clusterNames,
  clusterPhenotypes,
  defaultOptions,
  defaultRunSamples,
  dendrogramSegments,
  displayFraction,
  engineMessage,
  estimateSeconds,
  FIT_END,
  type FormState,
  formatDuration,
  formatRange,
  frequencies,
  hac,
  heatMatrix,
  heatValueToT,
  isMarkerParam,
  LABEL_END,
  labelSeconds,
  leftOutText,
  memLabel,
  mergingTableCsv,
  minmaxColumns,
  niceTicks,
  nonMarkerReason,
  parseEventCount,
  parseMergingTable,
  parseSeed,
  perSampleCap,
  planMergingTable,
  populationAt,
  progressStage,
  rdbu,
  runHint,
  runRemainingSeconds,
  seedError,
  sharedPopulations,
  similarPairs,
  simplifyPath,
  startEllipsis,
  TAIL_RATIO,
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
  it('creates one range gate per cluster, plain names without a phenotype', () => {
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
    expect(add.map((g) => g.name)).toEqual(['Metacluster 1', 'Metacluster 2', 'Metacluster 3'])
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
    expect(again.update.map((g) => [g.id, g.name])).toEqual([[renamed.id, 'Cluster 1']])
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

describe('cluster phenotype names', () => {
  // 4 clusters x 4 markers (CD4, CD25, CD127, CD8): cluster 1 CD4+ CD25+ CD127-, 2 CD8+, 3 flat, 4 empty
  const markers = ['CD4', 'CD25', 'CD127', 'CD8']
  const medians = [
    5,
    4,
    0.1,
    0.2, // C1
    0.3,
    0.2,
    2,
    5, // C2
    2,
    2,
    1,
    2, // C3
    0,
    0,
    0,
    0, // C4 (empty)
  ]
  const summary = { n: 4, d: 4, counts: [3000, 3000, 3000, 0], medians }
  it('names clusters from markers standing out against all events', () => {
    const p = clusterPhenotypes(summary, markers)
    expect(p[0]).toMatch(/^CD4\+ CD25\+/)
    expect(p[0]).toContain('CD127-')
    expect(p[1]?.startsWith('CD8+')).toBe(true)
    expect(p[3]).toBe('')
  })
  it('gives nothing when no marker stands out (one cluster, identical clusters)', () => {
    expect(clusterPhenotypes({ n: 1, d: 2, counts: [10], medians: [1, 2] }, ['A', 'B'])).toEqual([
      '',
    ])
    expect(clusterPhenotypes({ n: 2, d: 1, counts: [5, 5], medians: [3, 3] }, ['A'])).toEqual([
      '',
      '',
    ])
  })
  it('limits the number of markers named', () => {
    const wide = {
      n: 3,
      d: 6,
      counts: [1, 1, 1],
      medians: [9, 9, 9, 9, 0, 0, 0, 0, 0, 0, 9, 9, 0, 0, 0, 0, 0, 0],
    }
    const p = clusterPhenotypes(wide, ['A', 'B', 'C', 'D', 'E', 'F'], { z: 0.5 })
    expect(p[0]?.split(' ').filter((t) => t.endsWith('+')).length).toBeLessThanOrEqual(3)
  })
  it('puts the phenotype in the gate name and keeps names unique in the tree', () => {
    let k = 0
    const phenotypes = ['CD4+ CD25+ CD127-', '', 'CD8+']
    const first = clusterGates({
      column: 'K',
      runName: 'K',
      n: 3,
      parent: null,
      existing: [],
      makeId: () => `p${k++}`,
      phenotypes,
    })
    expect(first.add.map((g) => g.name)).toEqual(['C1 CD4+ CD25+ CD127-', 'Cluster 2', 'C3 CD8+'])
    // another run with the same phenotypes, under another parent: names stay unique in the tree
    const second = clusterGates({
      column: 'K2',
      runName: 'K2',
      n: 3,
      parent: 'other',
      existing: first.add,
      makeId: () => `q${k++}`,
      phenotypes,
    })
    const all = [...first.add, ...second.add].map((g) => g.name)
    expect(new Set(all).size).toBe(all.length)
    expect(second.add[0]?.name).toBe('K2 · C1 CD4+ CD25+ CD127-')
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
    expect(formatRange([0.2, 0.6])).toBe('<1 s')
  })
  it('counts gathering and labelling every event in the FlowSOM estimate (measured 36 s on 2M x 30)', () => {
    const small = estimateSeconds('flowsom', 200_000, 30)
    const all = estimateSeconds('flowsom', 200_000, 30, {}, 2_000_000)
    expect(small[1]).toBeLessThan(40)
    // measured 37 s in the engine, 65 s in a busy browser
    expect(all[0]).toBeLessThan(37)
    expect(all[1]).toBeGreaterThan(65)
    expect(labelSeconds('umap', 2_000_000, 30)).toBe(0)
    // 5M x 40: gathering 16 s, fit 21 s, labelling 38 s
    const huge = estimateSeconds('flowsom', 200_000, 40, {}, 5_000_000)
    expect(huge[0]).toBeLessThan(75)
    expect(huge[1]).toBeGreaterThan(75)
  })
  it('predicts the time left through the labelling phase', () => {
    // fit 17 s took 95%; labelling is 0.7 of that again
    expect(runRemainingSeconds(0.5, 9_000, 0.7)).toBeCloseTo(
      9 * (0.95 / 0.5 - 1) + 9 * 1.9 * 0.7 * (1 + TAIL_RATIO) + 1,
      5,
    )
    expect(runRemainingSeconds(0.05, 9_000, 0.7)).toBeNull()
    // labelling started 2 s ago and is at 30%: its own rate takes over, and the summary follows
    const p = FIT_END + 0.3 * 0.03
    expect(runRemainingSeconds(p, 20_000, 0.7, 2_000)).toBeCloseTo(
      2 * (0.7 / 0.3) + (2 / 0.3) * TAIL_RATIO + 1,
      5,
    )
    // just started: the ratio gives a prediction that is not "224 ms"
    expect(runRemainingSeconds(FIT_END + 0.0001, 17_000, 0.7, 100)).toBeGreaterThan(5)
    // the summary after 20 s of labelling: about 14 s, counted down, never "1.1 s" at once
    expect(runRemainingSeconds(0.985, 40_000, 0.7, 20_000, 4_000)).toBeCloseTo(11, 5)
    expect(runRemainingSeconds(0.985, 30_000, 0, 0)).toBeNull()
  })
  it('weighs the progress bar by how long each phase takes', () => {
    // no labelling phase: the engine's fraction as it is
    expect(displayFraction(0.5)).toBe(0.5)
    // labelling as long as the fit: the end of the fit is less than half the run
    expect(displayFraction(FIT_END, 1)).toBeCloseTo(1 / (2 + TAIL_RATIO), 5)
    expect(displayFraction(LABEL_END, 1)).toBeCloseTo(2 / (2 + TAIL_RATIO), 5)
    expect(displayFraction(1, 1)).toBeCloseTo(1, 5)
    expect(displayFraction(0.96, 1)).toBeGreaterThan(displayFraction(0.955, 1))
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
    expect(plan.add.map((g) => g.name)).toEqual(['Cluster 1', 'Cluster 3'])
    expect(plan.add.every((g) => g.stepId === 'run1')).toBe(true)
  })
  it('never re-attaches gates of another run with the same name', () => {
    const old: GateDoc = {
      id: 'old',
      name: 'Cluster 1',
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
    expect(plan.add[0]?.name).toBe('k 1 · Cluster 1')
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
  const sample = (id: string, groupId: string, names = ['A', 'B']) =>
    ({ id, groupId, params: names.map((name) => ({ name })) }) as never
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
      c: sample('c', 'o', ['A', 'C']),
    },
    sampleOrder: ['c1', 'a', 'b', 'c'],
  }
  it('takes the groups with the same panel, never the controls', () => {
    // Unstim and Stim share a panel; Other has another and stays separate
    expect(defaultRunSamples(doc, 's')).toEqual(['a', 'b'])
    expect(defaultRunSamples(doc, 'u')).toEqual(['a', 'b'])
    expect(defaultRunSamples(doc, 'o')).toEqual(['c'])
    expect(defaultRunSamples(doc, 'comp')).toEqual(['a', 'b'])
    expect(defaultRunSamples(doc, null)).toEqual(['a', 'b'])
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

describe('events cap', () => {
  it('reads what was typed, thousands separators included', () => {
    expect(parseEventCount('20000')).toBe(20_000)
    expect(parseEventCount('20,000')).toBe(20_000)
    expect(parseEventCount(' 20 000 ')).toBe(20_000)
    expect(parseEventCount('')).toBeNaN()
    expect(parseEventCount('2e4')).toBeNaN()
    expect(parseEventCount('-5')).toBeNaN()
  })
  it('honours a typed total of 20,000 of 300,000 events exactly', () => {
    const one = form({ kind: 'umap', maxEvents: parseEventCount('20,000') })
    expect(buildSpec(one, [300_000]).maxEventsPerSample).toBe(20_000)
    expect(buildSpec(one).maxEventsPerSample).toBe(20_000)
    // a per-sample kind uses the number as typed
    expect(
      buildSpec(form({ kind: 'kmeans', maxEvents: 20_000, options: defaultOptions('kmeans') }))
        .maxEventsPerSample,
    ).toBe(20_000)
  })
  it('lets samples with few events leave their share to the others', () => {
    const sizes = [1_000, 300_000, 300_000]
    const c = perSampleCap('umap', 20_000, 3, sizes)
    const used = sizes.reduce((a, z) => a + Math.min(c, z), 0)
    expect(used).toBeLessThanOrEqual(20_000)
    expect(used).toBeGreaterThan(19_990)
    // every sample small enough: all events, cap never below one
    expect(perSampleCap('umap', 20_000, 2, [100, 200])).toBe(200)
    expect(perSampleCap('umap', 1, 3, [10, 10, 10])).toBe(1)
  })
  it('says why Run is disabled in one line', () => {
    const none = form({ params: [] })
    expect(runHint(none, validateForm(none))).toBe('Tick at least one marker.')
    const one = form({ params: [{ param: 'CD3', transform: { type: 'linear' } }] })
    expect(runHint(one, validateForm(one))).toBe('Tick at least two markers.')
    expect(runHint(form(), [])).toBe('')
  })
})

describe('clusterNames', () => {
  const gate = (name: string, c: number, stepId = 's1') =>
    ({
      id: name,
      name,
      parent: null,
      stepId,
      dims: [{ param: 'col', transform: { type: 'linear' } }],
      shape: { kind: 'range', x: [c - 0.5, c + 0.5] },
    }) as never
  it('takes gate names of the run, skipping default names and other runs', () => {
    const groups = {
      g: {
        gates: {
          a: gate('B cells', 1),
          b: gate('Cluster 2', 2),
          c: gate('Other run', 3, 's2'),
        },
      },
    } as never
    const names = clusterNames(groups, 's1', 'col')
    expect([...names]).toEqual([[1, 'B cells']])
  })
})

describe('frequency-bar labels', () => {
  it('cut a long name at the start, where sample names agree', () => {
    expect(startEllipsis('PBMC8_30min_patient1_BCR-XL', 16)).toBe('…patient1_BCR-XL')
    expect(startEllipsis('short', 16)).toBe('short')
  })
})

describe('merging table', () => {
  it('reads a CATALYST merging table with or without a header', () => {
    const t = parseMergingTable('original_cluster\tnew_cluster\n1\tB cells\n2\t"B cells"\n3\tNK\n')
    expect(t).toEqual({
      rows: [
        { cluster: 1, population: 'B cells' },
        { cluster: 2, population: 'B cells' },
        { cluster: 3, population: 'NK' },
      ],
    })
    expect(parseMergingTable('1;T\n2;T')).toEqual({
      rows: [
        { cluster: 1, population: 'T' },
        { cluster: 2, population: 'T' },
      ],
    })
    expect(parseMergingTable('cluster,population\nx,T')).toHaveProperty('error')
    expect(parseMergingTable('1,')).toHaveProperty('error')
  })
  it('turns populations into merges and names, on top of earlier merges', () => {
    const rows = [
      { cluster: 1, population: 'B' },
      { cluster: 2, population: 'B' },
      { cluster: 4, population: 'T' },
      { cluster: 5, population: 'T' },
      { cluster: 6, population: 'T' }, // merged into 5 before
      { cluster: 3, population: 'NK' },
    ]
    const p = planMergingTable(rows, 6, [[5, 6]])
    if ('error' in p) throw new Error(p.error)
    expect(p.added).toEqual([
      [1, 2],
      [4, 5],
    ])
    expect(p.merges).toEqual([
      [1, 2],
      [4, 5, 6],
    ])
    expect([...p.names]).toEqual([
      [1, 'B'],
      [4, 'T'],
      [3, 'NK'],
    ])
    expect(planMergingTable([{ cluster: 9, population: 'X' }], 6, [])).toHaveProperty('error')
    expect(
      planMergingTable(
        [
          { cluster: 1, population: 'X' },
          { cluster: 1, population: 'Y' },
        ],
        6,
        [],
      ),
    ).toHaveProperty('error')
  })
  it('exports the current table, one line per original cluster', () => {
    expect(mergingTableCsv(3, [[1, 3]], new Map([[1, 'B, naive']]), 'MC')).toBe(
      'original_cluster,new_cluster\n1,"B, naive"\n2,MC2\n3,"B, naive"\n',
    )
  })
})

describe('markers only', () => {
  const m = (name: string, stain?: string) => ({ name, stain, kind: 'mass' as const })
  it('leaves barcodes, DNA and technical channels out', () => {
    expect(nonMarkerReason(m('Pd102Di', 'BC1'))).toBe('barcodes')
    expect(nonMarkerReason(m('Pd110Di'))).toBe('barcodes')
    expect(nonMarkerReason(m('BC7'))).toBe('barcodes')
    expect(nonMarkerReason(m('Ir191Di', 'DNA-1'))).toBe('DNA')
    expect(nonMarkerReason(m('193Ir_DNA2'))).toBe('DNA')
    expect(nonMarkerReason(m('Cell_length'))).toBe('technical')
    expect(nonMarkerReason(m('Ce140Di', 'Bead'))).toBe('technical')
    expect(nonMarkerReason(m('Er170Di', 'CD3'))).toBeNull()
    expect(nonMarkerReason({ name: 'FL1-A', stain: 'CD4', kind: 'fluor' })).toBeNull()
  })
  it('keeps markers and says what it left out', () => {
    const ps = [m('Er170Di', 'CD3'), m('Pd102Di', 'BC1'), m('Pd104Di', 'BC2'), m('Ir191Di', 'DNA1')]
    expect(ps.filter(isMarkerParam).map((p) => p.stain)).toEqual(['CD3'])
    expect(isMarkerParam({ name: 'FSC-A', kind: 'scatter' })).toBe(false)
    expect(leftOutText(ps)).toBe('BC1, BC2 (barcodes); DNA1 (DNA)')
  })
})
