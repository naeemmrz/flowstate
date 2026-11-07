import { describe, expect, it } from 'vitest'
import { applyAlias, compute, computeRetrying, engineDims, type Job } from './useTableStats'

const job = (key: string): Job =>
  ({
    id: 's',
    eid: 'e',
    gates: [],
    params: [],
    key,
    populations: [],
    stats: [],
    scaleParams: [],
    scaleStats: [],
  }) as never

const result = { results: { __all__: { count: 5, params: {} } } }

describe('table stats scheduling', () => {
  it('a job started by an earlier run is awaited, not skipped or repeated', async () => {
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => {
      release = r
    })
    const engine = {
      stats: async () => {
        calls++
        await gate
        return result
      },
    } as never
    const j = job('k1')
    const first = compute(engine, j) // the run that was re-planned away
    const second = compute(engine, j) // the new run reaches the same job while it is in flight
    release()
    expect(await second).toBe(result)
    expect(await first).toBe(result)
    expect(calls).toBe(1)
    // and afterwards it is cached
    expect(await compute(engine, j)).toBe(result)
    expect(calls).toBe(1)
  })
  it('a failing job is retried, then reported', async () => {
    let calls = 0
    const flaky = {
      stats: async () => {
        if (++calls < 3) throw new Error('busy')
        return result
      },
    } as never
    expect(await computeRetrying(flaky, job('k2'), () => true)).toBe(result)
    expect(calls).toBe(3)
    const dead = {
      stats: async () => {
        throw new Error('no sample')
      },
    } as never
    await expect(computeRetrying(dead, job('k3'), () => true)).rejects.toThrow('no sample')
  })
})

describe('mapped channels in table columns', () => {
  const doc = { transformDefaults: {}, samples: {} } as never
  const smp = {
    id: 's',
    params: [{ name: 'BUV395-A', kind: 'fluor', range: 1000 }],
    transforms: {},
    paramMap: { CD3: 'BUV395-A' },
  } as never
  it('a native column and a mapped one on the same channel are requested once', () => {
    const alias: Record<string, string> = {}
    const dims = engineDims(doc, 's', smp, ['CD3', 'BUV395-A'], alias)
    expect(dims.map((d) => d.param)).toEqual(['BUV395-A'])
    expect(alias).toEqual({ 'BUV395-A': 'CD3' })
  })
  it('the result is also given under the gate parameter name; the native one stays', () => {
    const r = { results: { __all__: { count: 1, params: { 'BUV395-A': { median: 7 } } } } } as never
    applyAlias(r, { 'BUV395-A': 'CD3' })
    const p = (r as { results: { __all__: { params: Record<string, unknown> } } }).results.__all__
      .params
    expect(p.CD3).toEqual({ median: 7 })
    expect(p['BUV395-A']).toEqual({ median: 7 })
  })
})
