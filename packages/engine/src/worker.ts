/// <reference lib="webworker" />
import * as Comlink from 'comlink'
import init, { engine_version, hello, summarize_fcs } from '../wasm/flowstate.js'

let ready: Promise<void> | null = null
function ensure(): Promise<void> {
  ready ??= init().then(() => undefined)
  return ready
}

const api = {
  async engineVersion() {
    await ensure()
    return engine_version()
  },
  async hello(name: string) {
    await ensure()
    return hello(name)
  },
  async summarizeFcs(bytes: Uint8Array) {
    await ensure()
    return summarize_fcs(bytes)
  },
}
export type WorkerApi = typeof api
Comlink.expose(api)
