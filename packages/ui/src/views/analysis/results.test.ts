import type { AnalysisResult } from '@flowstate/engine'
import { describe, expect, it } from 'vitest'
import {
  abundanceCsv,
  embeddedGate,
  isEmbeddedGate,
  legendTicks,
  paramLabelMap,
  runCoverage,
  sharedInputPopulation,
} from './results'

describe('result helpers', () => {
  it('labels markers as detector · stain', () => {
    const m = paramLabelMap([
      {
        params: [
          { name: 'BUV395-A', stain: 'CD3' },
          { name: 'FSC-A', stain: null },
          { name: 'CD4', stain: 'CD4' },
        ],
      },
    ])
    expect(m).toEqual({ 'BUV395-A': 'BUV395-A · CD3', 'FSC-A': 'FSC-A', CD4: 'CD4' })
  })

  it('reports subsampling and propagation', () => {
    const r = { n_used: 20_000, n_total: 300_000, propagated: true } as AnalysisResult
    expect(runCoverage(r)).toEqual({
      used: 20_000,
      total: 300_000,
      subsampled: true,
      propagated: true,
    })
    expect(runCoverage({ n_used: 10 } as AnalysisResult).subsampled).toBe(false)
  })

  it('recognises its own embedded-subsample gate', () => {
    const g = embeddedGate('e1', 'UMAP 1', 'UMAP 1_1', 'cells')
    expect(g.name).toBe('UMAP 1 · embedded subsample')
    expect(isEmbeddedGate(g, 'UMAP 1_1', 'cells')).toBe(true)
    expect(isEmbeddedGate(g, 'UMAP 1_1', null)).toBe(false)
    expect(isEmbeddedGate({ ...g, shape: { kind: 'range', x: [0, 1] } }, 'UMAP 1_1', 'cells')).toBe(
      false,
    )
  })

  it('finds the population shared by all inputs', () => {
    expect(sharedInputPopulation({ inputs: [{ population: 'a' }, { population: 'a' }] })).toBe('a')
    expect(sharedInputPopulation({ inputs: [{ population: 'a' }, { population: null }] })).toBe(
      undefined,
    )
    expect(sharedInputPopulation({})).toBe(null)
  })

  it('writes counts and percentages per sample as CSV', () => {
    const csv = abundanceCsv(
      ['d1', 'd,2'],
      [
        [3, 1],
        [0, 0],
      ],
      (id) => `Cluster ${id}`,
    )
    expect(csv.trim().split('\n')).toEqual([
      'sample,cluster,count,percent',
      'd1,Cluster 1,3,75.000',
      'd1,Cluster 2,1,25.000',
      '"d,2",Cluster 1,0,0',
      '"d,2",Cluster 2,0,0',
    ])
  })

  it('places legend ticks inside the colour range', () => {
    const t = legendTicks(
      [
        { value: 0, label: '0' },
        { value: 5, label: '5' },
        { value: 20, label: '20' },
      ],
      [0, 10],
    )
    expect(t.map((x) => [x.label, x.pos])).toEqual([
      ['0', 0],
      ['5', 0.5],
    ])
  })

  it('drops a legend tick that would print over its neighbour ("0 1" on an arcsinh bar)', () => {
    const asinh = (v: number) => Math.asinh(v / 5)
    const t = legendTicks(
      [0, 1, 10, 100, 1000].map((v) => ({ value: asinh(v), label: String(v) })),
      [0, asinh(1000)],
      0.145,
    )
    expect(t.map((x) => x.label)).toEqual(['0', '10', '100', '1000'])
  })
})
