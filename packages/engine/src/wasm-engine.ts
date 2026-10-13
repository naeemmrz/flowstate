import * as Comlink from 'comlink'
import { RpcEngine } from './rpc-engine'
import type { RpcOut, Transport } from './types'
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
  dispose() {
    this.worker.terminate()
  }
}

export class WasmEngine extends RpcEngine {
  constructor() {
    super(new WasmTransport())
  }
}
