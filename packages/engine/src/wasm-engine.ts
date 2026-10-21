import * as Comlink from 'comlink'
import type { FitMessage } from './fit-worker'
import { RpcEngine } from './rpc-engine'
import type { AnalysisRunOptions, RpcOut, Transport } from './types'
import type { WorkerApi } from './worker'

export class WasmTransport implements Transport {
  readonly kind = 'wasm' as const
  private worker: Worker
  private api: Comlink.Remote<WorkerApi>

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'flowstate-engine',
    })
    this.api = Comlink.wrap<WorkerApi>(this.worker)
  }
  engineVersion() {
    return this.api.engineVersion()
  }
  async rpc(method: string, json: string, bin?: Uint8Array): Promise<RpcOut> {
    const payload = bin ?? new Uint8Array(0)
    const arg = bin && bin.byteLength > 0 ? Comlink.transfer(payload, [payload.buffer]) : payload
    return this.api.rpc(method, json, arg)
  }
  /** Analysis fits run in their own worker (created on demand, terminated to cancel). */
  private fitter: Worker | null = null
  private fitSeq = 0
  fit(json: string, bin: Uint8Array, opts: AnalysisRunOptions): Promise<RpcOut> {
    if (!this.fitter) {
      this.fitter = new Worker(new URL('./fit-worker.ts', import.meta.url), {
        type: 'module',
        name: 'flowstate-analysis',
      })
    }
    const w = this.fitter
    const id = ++this.fitSeq
    return new Promise<RpcOut>((resolve, reject) => {
      const done = () => {
        w.removeEventListener('message', onMsg)
        opts.signal?.removeEventListener('abort', onAbort)
      }
      const onMsg = (e: MessageEvent<FitMessage>) => {
        const m = e.data
        if (m.id !== id) return
        if (m.type === 'progress') return opts.onProgress?.(m.p)
        done()
        if (m.type === 'done') resolve({ json: m.json, bin: m.bin })
        else reject(new Error(m.message))
      }
      const onAbort = () => {
        done()
        // a synchronous wasm fit cannot be interrupted from outside: stop the worker instead
        w.terminate()
        if (this.fitter === w) this.fitter = null
        reject(new Error('Run cancelled.'))
      }
      if (opts.signal?.aborted) return onAbort()
      w.addEventListener('message', onMsg)
      opts.signal?.addEventListener('abort', onAbort)
      w.postMessage({ id, json, bin }, [bin.buffer])
    })
  }
  dispose() {
    this.worker.terminate()
    this.fitter?.terminate()
  }
}

export class WasmEngine extends RpcEngine {
  constructor() {
    super(new WasmTransport())
  }
}
