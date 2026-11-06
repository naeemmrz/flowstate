import * as Comlink from 'comlink'
import type { FitMessage } from './fit-worker'
import { RpcEngine } from './rpc-engine'
import { isWasmTrap, OUT_OF_MEMORY } from './trap'
import type { AnalysisRunOptions, RpcOut, Transport } from './types'
import type { WorkerApi } from './worker'

export class WasmTransport implements Transport {
  readonly kind = 'wasm' as const
  private worker!: Worker
  private api!: Comlink.Remote<WorkerApi>
  /** Calls waiting on the engine worker: all fail when it is replaced. */
  private waiting = new Set<(e: Error) => void>()
  private restartListeners = new Set<() => void>()

  constructor() {
    this.spawn()
  }
  private spawn() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'flowstate-engine',
    })
    this.api = Comlink.wrap<WorkerApi>(this.worker)
  }
  engineVersion() {
    return this.api.engineVersion()
  }
  onRestart(cb: () => void) {
    this.restartListeners.add(cb)
    return () => void this.restartListeners.delete(cb)
  }
  /**
   * After a trap the wasm instance (and its engine session, locked mid-call) is unusable: start a
   * fresh worker. Loaded samples are gone with the old one; listeners reload them.
   */
  private restart() {
    if (this.disposed) return
    this.worker.terminate()
    this.spawn()
    const err = new Error('The engine was restarted after running out of memory; try again.')
    for (const rej of [...this.waiting]) rej(err)
    this.waiting.clear()
    this.preloadFitter()
    for (const cb of [...this.restartListeners]) cb()
  }
  async rpc(method: string, json: string, bin?: Uint8Array): Promise<RpcOut> {
    const payload = bin ?? new Uint8Array(0)
    const arg = bin && bin.byteLength > 0 ? Comlink.transfer(payload, [payload.buffer]) : payload
    const api = this.api
    return new Promise<RpcOut>((resolve, reject) => {
      this.waiting.add(reject)
      api
        .rpc(method, json, arg)
        .then(resolve, (e) => {
          if (api === this.api && isWasmTrap(e)) {
            this.restart()
            reject(new Error(OUT_OF_MEMORY))
          } else reject(e)
        })
        .finally(() => this.waiting.delete(reject))
    })
  }
  /**
   * Analysis fits run in their own worker, terminated to cancel. One is started (and its wasm
   * loaded) once the engine is up, and a fresh one after each cancel, so runs work offline.
   */
  private fitter: { w: Worker; failed: boolean } | null = null
  private fitSeq = 0
  private disposed = false

  /** Start the analysis worker ahead of the first run. */
  preloadFitter() {
    if (!this.disposed && !this.fitter) this.fitter = this.spawnFitter()
  }

  private spawnFitter() {
    const w = new Worker(new URL('./fit-worker.ts', import.meta.url), {
      type: 'module',
      name: 'flowstate-analysis',
    })
    const f = { w, failed: false }
    // the script could not be fetched (offline, a failed chunk load)
    w.addEventListener('error', () => {
      f.failed = true
    })
    w.postMessage({ id: 0, json: '', bin: new Uint8Array(0), boot: true })
    return f
  }

  fit(json: string, bin: Uint8Array, opts: AnalysisRunOptions): Promise<RpcOut> {
    if (!this.fitter || this.fitter.failed) {
      this.fitter?.w.terminate()
      this.fitter = this.spawnFitter()
    }
    const f = this.fitter
    const w = f.w
    const id = ++this.fitSeq
    return new Promise<RpcOut>((resolve, reject) => {
      const done = () => {
        w.removeEventListener('message', onMsg)
        w.removeEventListener('error', onError)
        opts.signal?.removeEventListener('abort', onAbort)
      }
      const drop = () => {
        w.terminate()
        if (this.fitter === f) this.fitter = null
      }
      const onMsg = (e: MessageEvent<FitMessage>) => {
        const m = e.data
        if (m.id !== id) return
        if (m.type === 'progress') return opts.onProgress?.(m.p)
        done()
        if (m.type === 'done') return resolve({ json: m.json, bin: m.bin })
        // a trapped wasm instance must not run again: next run gets a fresh worker
        if (m.trap) {
          drop()
          this.preloadFitter()
        }
        reject(new Error(m.message))
      }
      const onError = () => {
        done()
        drop()
        reject(new Error(FIT_LOAD_FAILED))
      }
      const onAbort = () => {
        done()
        // a synchronous wasm fit cannot be interrupted from outside: stop the worker instead
        drop()
        this.preloadFitter()
        reject(new Error('Run cancelled.'))
      }
      if (opts.signal?.aborted) return onAbort()
      w.addEventListener('message', onMsg)
      w.addEventListener('error', onError)
      opts.signal?.addEventListener('abort', onAbort)
      w.postMessage({ id, json, bin }, [bin.buffer])
    })
  }
  dispose() {
    this.disposed = true
    this.worker.terminate()
    this.fitter?.w.terminate()
  }
}

const FIT_LOAD_FAILED =
  'Could not load the analysis worker (offline, or the app was updated). Check the connection and run again.'

export class WasmEngine extends RpcEngine {
  constructor() {
    const t = new WasmTransport()
    super(t)
    // once the engine is up, have the analysis worker ready too (runs then work offline)
    void t
      .engineVersion()
      .then(() => t.preloadFitter())
      .catch(() => undefined)
  }
}
