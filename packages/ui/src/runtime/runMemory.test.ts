import { describe, expect, it } from 'vitest'
import { bytesPerFitEvent, runMemory, runMemoryProblem, shapeOfRequest } from './runMemory'
import { MEMORY_BUDGET } from './runtime'

describe('analysis run memory', () => {
  it('lets the default FlowSOM on 5M x 40 through (within the budget in both engines)', () => {
    const shape = { kind: 'flowsom' as const, total: 5e6, fit: 2e5, params: 40 }
    const m = runMemory(shape, 5e6 * 47 * 4)
    expect(m.samples).toBeGreaterThan(2.6e9)
    expect(m.samples).toBeLessThan(MEMORY_BUDGET)
    expect(m.worker).toBeGreaterThan(1.6e9)
    expect(m.worker).toBeLessThan(2.2e9)
    expect(runMemoryProblem(shape, 5e6 * 47 * 4)).toBeNull()
  })
  it('costs about 1.9 KB per UMAP event at 30 parameters', () => {
    expect(bytesPerFitEvent('umap', 30)).toBeGreaterThan(1700)
    expect(bytesPerFitEvent('umap', 30)).toBeLessThan(2100)
  })
  it('refuses UMAP on all 2M x 30 events and suggests a size that fits', () => {
    const shape = { kind: 'umap' as const, total: 2e6, fit: 2e6, params: 30 }
    const p = runMemoryProblem(shape, 2e6 * 37 * 4)
    expect(p?.message).toMatch(/needs about [\d.]+ GB/)
    expect(p?.suggest).toBeGreaterThan(500_000)
    expect(p?.suggest).toBeLessThan(2e6)
    // the suggestion itself fits
    expect(runMemoryProblem({ ...shape, fit: p?.suggest ?? 0 }, 2e6 * 37 * 4)).toBeNull()
  })
  it('lets the default UMAP on 2M x 30 through', () => {
    expect(
      runMemoryProblem({ kind: 'umap', total: 2e6, fit: 5e4, params: 30 }, 2e6 * 37 * 4),
    ).toBeNull()
  })
  it('suggests nothing when the features alone do not fit', () => {
    const p = runMemoryProblem({ kind: 'flowsom', total: 3e7, fit: 2e5, params: 40 }, 0)
    expect(p?.suggest).toBeNull()
    expect(p?.message).toMatch(/fewer parameters/)
  })
  it('reads the shape of a stored request', () => {
    const s = shapeOfRequest(
      {
        kind: 'umap',
        params: [{}, {}, {}],
        max_events_per_sample: 100,
        options: { n_neighbors: 30 },
        inputs: [{ sample: 'a' }, { sample: 'b' }],
      },
      (id) => (id === 'a' ? 1000 : 50),
    )
    expect(s).toMatchObject({ kind: 'umap', total: 1050, fit: 150, params: 3 })
  })
})
