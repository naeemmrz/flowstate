import { describe, expect, it } from 'vitest'
import { compute, computeRetrying, type Job } from './useTableStats'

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
