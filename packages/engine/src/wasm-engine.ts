import { FcsSummary } from '@flowstate/schemas'
import * as Comlink from 'comlink'
import type { Engine } from './types'
import type { WorkerApi } from './worker'

export class WasmEngine implements Engine {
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
  hello(name: string) {
    return this.api.hello(name)
  }
  async summarizeFcs(bytes: Uint8Array) {
    const raw = await this.api.summarizeFcs(Comlink.transfer(bytes, [bytes.buffer]))
    return FcsSummary.parse(raw)
  }
  dispose() {
    this.worker.terminate()
  }
}
