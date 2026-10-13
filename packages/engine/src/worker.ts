/// <reference lib="webworker" />
import * as Comlink from 'comlink'
import init, { engine_version, rpc } from '../wasm/flowstate.js'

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
  async rpc(method: string, json: string, bin: Uint8Array) {
    await ensure()
    const out = rpc(method, json, bin)
    const result = { json: out.json, bin: out.bin }
    out.free()
    return Comlink.transfer(result, [result.bin.buffer])
  },
}
export type WorkerApi = typeof api
Comlink.expose(api)
