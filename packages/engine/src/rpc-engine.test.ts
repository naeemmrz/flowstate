import { describe, expect, it } from 'vitest'
import { RpcEngine } from './rpc-engine'
import { isWasmTrap, OUT_OF_MEMORY_RUN } from './trap'
import type { AnalysisRequest, AnalysisRunOptions, RpcOut, Transport } from './types'

const req: AnalysisRequest = {
  kind: 'kmeans',
  name: 'km',
  inputs: [{ sample: 's1', gates: [], population: null }],
  params: [],
  max_events_per_sample: 100,
  seed: 1,
  options: { k: 3 },
}
const out = (v: unknown, bin = new Uint8Array(0)): RpcOut => ({ json: JSON.stringify(v), bin })

/** Transport that records calls and fits through a test hook. */
class SplitTransport implements Transport {
  readonly kind = 'wasm' as const
  calls: string[] = []
  constructor(private readonly fitImpl: (opts: AnalysisRunOptions) => Promise<RpcOut>) {}
  async engineVersion() {
    return 't'
  }
  async rpc(method: string, json: string): Promise<RpcOut> {
    this.calls.push(method)
    if (method === 'analysis_prepare')
      return out({ token: 7, d: 2, scaled: true, chunks: [{ sample: 's1', n_all: 3, n_pick: 2 }] })
    if (method === 'analysis_commit') {
      expect(JSON.parse(json)).toEqual({ token: 7, names: ['km'] })
      return out({ columns: [{ sample: 's1', name: 'km' }], new_params: {} })
    }
    return out({})
  }
  fit(json: string, _bin: Uint8Array, opts: AnalysisRunOptions) {
    expect(JSON.parse(json)).toMatchObject({ kind: 'kmeans', d: 2, options: { k: 3 } })
    return this.fitImpl(opts)
  }
  dispose() {}
}

describe('split analysis run', () => {
  it('prepares, fits off-engine with progress, then commits', async () => {
    const t = new SplitTransport(async (o) => {
      o.onProgress?.(0.5)
      return out({ names: ['km'], n_used: 2, n_total: 3, propagated: true })
    })
    const seen: number[] = []
    const r = await new RpcEngine(t).runAnalysis(req, { onProgress: (p) => seen.push(p) })
    expect(t.calls).toEqual(['analysis_prepare', 'analysis_commit'])
    expect(seen).toEqual([0.5])
    expect(r).toMatchObject({ n_used: 2, n_total: 3, propagated: true, scaled: true })
    expect(r.columns).toHaveLength(1)
  })
  it('discards the prepared run when the fit is cancelled', async () => {
    const t = new SplitTransport(() => Promise.reject(new Error('Run cancelled.')))
    await expect(new RpcEngine(t).runAnalysis(req)).rejects.toThrow('Run cancelled.')
    expect(t.calls).toEqual(['analysis_prepare', 'analysis_discard'])
  })
  it('says what happened when the fit traps, not "unreachable"', async () => {
    const trap = Object.assign(new Error('unreachable'), { name: 'RuntimeError' })
    const t = new SplitTransport(() => Promise.reject(trap))
    await expect(new RpcEngine(t).runAnalysis(req)).rejects.toThrow(OUT_OF_MEMORY_RUN)
    expect(t.calls).toEqual(['analysis_prepare', 'analysis_discard'])
  })
  it('keeps other fit errors as they are', async () => {
    const t = new SplitTransport(() => Promise.reject(new Error('Need at least 10 events')))
    await expect(new RpcEngine(t).runAnalysis(req)).rejects.toThrow('Need at least 10 events')
  })
})

describe('wasm trap detection', () => {
  it('recognises traps and refused allocations only', () => {
    expect(isWasmTrap(Object.assign(new Error('x'), { name: 'RuntimeError' }))).toBe(true)
    expect(isWasmTrap(new Error('unreachable'))).toBe(true)
    expect(isWasmTrap(new Error('RuntimeError: memory access out of bounds'))).toBe(true)
    expect(isWasmTrap(new Error('Array buffer allocation failed'))).toBe(true)
    expect(isWasmTrap(new Error('engine is busy (re-entrant call)'))).toBe(false)
    expect(isWasmTrap(new Error('Run cancelled.'))).toBe(false)
    expect(isWasmTrap('Neighbours must be between 2 and 9.')).toBe(false)
  })
})
