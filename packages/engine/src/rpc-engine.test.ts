import { describe, expect, it } from 'vitest'
import { RpcEngine } from './rpc-engine'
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
})
