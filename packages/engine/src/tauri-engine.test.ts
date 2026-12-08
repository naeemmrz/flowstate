import { describe, expect, it } from 'vitest'
import { RpcEngine } from './rpc-engine'
import { type MakeChannel, type ProgressChannel, TauriTransport } from './tauri-engine'
import { ENGINE_CRASHED, ENGINE_CRASHED_RUN, ENGINE_RESTARTED } from './trap'
import type { AnalysisRequest } from './types'

const enc = new TextEncoder()
const dec = new TextDecoder()

/** The native side's frame: u32le json length, json, binary. */
function frame(json: string, bin: Uint8Array): ArrayBuffer {
  const j = enc.encode(json)
  const out = new Uint8Array(4 + j.length + bin.length)
  new DataView(out.buffer).setUint32(0, j.length, true)
  out.set(j, 4)
  out.set(bin, 4 + j.length)
  return out.buffer
}
function unframe(body: Uint8Array): { json: string; bin: Uint8Array } {
  const n = new DataView(body.buffer, body.byteOffset).getUint32(0, true)
  return { json: dec.decode(body.subarray(4, 4 + n)), bin: body.slice(4 + n) }
}

type Call = { cmd: string; args: unknown; headers: Record<string, string> }
type Handler = (c: Call, channel: FakeChannel | undefined) => Promise<unknown>

class FakeChannel implements ProgressChannel {
  constructor(
    public onmessage: (p: number) => void,
    readonly id: number,
  ) {}
  toJSON() {
    return `__CHANNEL__:${this.id}`
  }
}

/** A mocked `invoke` + `Channel` pair: channels are found by the id the call names. */
function mockTauri(handler: Handler) {
  const calls: Call[] = []
  const channels = new Map<string, FakeChannel>()
  const makeChannel: MakeChannel = (onmessage) => {
    const c = new FakeChannel(onmessage, channels.size + 1)
    channels.set(c.toJSON(), c)
    return c
  }
  const invoke = (<T>(
    cmd: string,
    args?: Record<string, unknown> | ArrayBuffer | Uint8Array,
    options?: { headers: Record<string, string> },
  ) => {
    const c = { cmd, args, headers: options?.headers ?? {} }
    calls.push(c)
    return handler(c, channels.get(c.headers['x-channel'] ?? '')) as Promise<T>
  }) as ConstructorParameters<typeof TauriTransport>[0]
  return { calls, invoke, makeChannel }
}

const req: AnalysisRequest = {
  kind: 'kmeans',
  name: 'km',
  inputs: [{ sample: 's1', gates: [], population: null }],
  params: [],
  max_events_per_sample: 100,
  seed: 1,
  options: { k: 3 },
}

/** Native side of a split run: prepare, then `nativeFit`, then commit. */
const splitRun =
  (nativeFit: Handler): Handler =>
  async (c, ch) => {
    if (c.cmd === 'analysis_fit') return nativeFit(c, ch)
    if (c.cmd !== 'rpc') return null
    const method = c.headers['x-method']
    if (method === 'analysis_prepare')
      return frame(
        JSON.stringify({ token: 7, d: 2, scaled: true, chunks: [{ n_all: 3, n_pick: 2 }] }),
        new Uint8Array([1, 2, 3, 4]),
      )
    if (method === 'analysis_commit')
      return frame(
        JSON.stringify({ columns: [{ sample: 's1', name: 'km' }], new_params: {} }),
        new Uint8Array(0),
      )
    return frame('{}', new Uint8Array(0))
  }

describe('TauriTransport.fit', () => {
  it('runs prepare, a native fit with streamed progress, then commit', async () => {
    const t = mockTauri(
      splitRun(async (c, ch) => {
        // the features of analysis_prepare go in the body; the spec names the run's shape
        const body = unframe(c.args as Uint8Array)
        expect(JSON.parse(body.json)).toMatchObject({ kind: 'kmeans', d: 2, options: { k: 3 } })
        expect([...body.bin]).toEqual([1, 2, 3, 4])
        expect(c.headers['x-run']).toMatch(/^tab1:/)
        ch?.onmessage(0.25)
        ch?.onmessage(0.75)
        return frame(JSON.stringify({ names: ['km'], n_used: 2 }), new Uint8Array(12))
      }),
    )
    const e = new RpcEngine(new TauriTransport(t.invoke, 'tab1', t.makeChannel))
    const seen: number[] = []
    const r = await e.runAnalysis(req, { onProgress: (p) => seen.push(p) })
    expect(seen).toEqual([0.25, 0.75])
    expect(r).toMatchObject({ n_used: 2, scaled: true, columns: [{ sample: 's1', name: 'km' }] })
    const methods = t.calls.map((c) => (c.cmd === 'rpc' ? c.headers['x-method'] : c.cmd))
    expect(methods).toEqual(['analysis_prepare', 'analysis_fit', 'analysis_commit'])
    // the run holds no session: the fit is not tied to this tab's engine state
    expect(t.calls[1]?.headers['x-session']).toBeUndefined()
  })

  it('cancels at once, tells the native fit to stop and discards the prepared run', async () => {
    const ctrl = new AbortController()
    let finish: (v: unknown) => void = () => undefined
    const t = mockTauri(
      splitRun(
        (_c, ch) =>
          new Promise((resolve) => {
            ch?.onmessage(0.1)
            ctrl.abort()
            // progress arriving after the cancel is not reported
            ch?.onmessage(0.2)
            finish = resolve
          }),
      ),
    )
    const e = new RpcEngine(new TauriTransport(t.invoke, 'tab1', t.makeChannel))
    const seen: number[] = []
    await expect(
      e.runAnalysis(req, { onProgress: (p) => seen.push(p), signal: ctrl.signal }),
    ).rejects.toThrow('Run cancelled.')
    finish(frame(JSON.stringify({ names: ['km'] }), new Uint8Array(0)))
    expect(seen).toEqual([0.1])
    const fit = t.calls.find((c) => c.cmd === 'analysis_fit')
    const cancel = t.calls.find((c) => c.cmd === 'analysis_cancel')
    expect(cancel?.args).toEqual({ run: fit?.headers['x-run'] })
    expect(t.calls.some((c) => c.headers['x-method'] === 'analysis_discard')).toBe(true)
    expect(t.calls.some((c) => c.headers['x-method'] === 'analysis_commit')).toBe(false)
  })

  it('a run cancelled before its fit starts never reaches the native side', async () => {
    const t = mockTauri(splitRun(async () => frame('{}', new Uint8Array(0))))
    const tr = new TauriTransport(t.invoke, 'tab1', t.makeChannel)
    const ctrl = new AbortController()
    ctrl.abort()
    await expect(tr.fit?.('{}', new Uint8Array(0), { signal: ctrl.signal })).rejects.toThrow(
      'Run cancelled.',
    )
    expect(t.calls).toEqual([])
  })

  it('a panic in the fit fails only the run (no restart)', async () => {
    const t = mockTauri(
      splitRun(() => Promise.reject('engine panic: analysis_fit: index out of bounds')),
    )
    const tr = new TauriTransport(t.invoke, 'tab1', t.makeChannel)
    let restarts = 0
    tr.onRestart(() => restarts++)
    const err = console.error
    console.error = () => undefined
    try {
      await expect(new RpcEngine(tr).runAnalysis(req)).rejects.toThrow(ENGINE_CRASHED_RUN)
    } finally {
      console.error = err
    }
    expect(restarts).toBe(0)
  })

  it('without a channel factory, runs are one run_analysis call', async () => {
    const t = mockTauri(async (c) =>
      frame(
        JSON.stringify(
          c.headers['x-method'] === 'run_analysis'
            ? { n_used: 5, columns: [], new_params: {} }
            : {},
        ),
        new Uint8Array(0),
      ),
    )
    const tr = new TauriTransport(t.invoke, 'tab1')
    expect(tr.fit).toBeUndefined()
    const r = await new RpcEngine(tr).runAnalysis(req)
    expect(r.n_used).toBe(5)
    expect(t.calls.map((c) => c.headers['x-method'])).toEqual(['run_analysis'])
  })
})

describe('TauriTransport errors', () => {
  it('a panic restarts the tab engine and says so', async () => {
    const t = mockTauri(() => Promise.reject('engine panic: hist2d: attempt to divide by zero'))
    const tr = new TauriTransport(t.invoke, 'tab1', t.makeChannel)
    let restarts = 0
    tr.onRestart(() => restarts++)
    const err = console.error
    console.error = () => undefined
    try {
      await expect(tr.rpc('hist2d', '{}')).rejects.toThrow(ENGINE_CRASHED)
    } finally {
      console.error = err
    }
    expect(restarts).toBe(1)
  })
  it('a panic in prepare or commit fails the run with the run message', async () => {
    const t = mockTauri(() => Promise.reject('engine panic: analysis_prepare: boom'))
    const err = console.error
    console.error = () => undefined
    try {
      await expect(
        new RpcEngine(new TauriTransport(t.invoke, 'tab1', t.makeChannel)).runAnalysis(req),
      ).rejects.toThrow(ENGINE_CRASHED_RUN)
    } finally {
      console.error = err
    }
  })
  it('a call that waited on a crashed engine says it was restarted, without a second restart', async () => {
    const t = mockTauri(() => Promise.reject('engine restarted: stats'))
    const tr = new TauriTransport(t.invoke, 'tab1')
    let restarts = 0
    tr.onRestart(() => restarts++)
    await expect(tr.rpc('stats', '{}')).rejects.toThrow(ENGINE_RESTARTED)
    expect(restarts).toBe(0)
  })
  it('engine errors reject as Error objects, as on the web', async () => {
    const t = mockTauri(() => Promise.reject('Unknown sample "x".'))
    const e = await new TauriTransport(t.invoke).rpc('stats', '{}').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toBe('Unknown sample "x".')
  })
})
