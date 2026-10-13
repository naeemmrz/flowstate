/// <reference lib="webworker" />
import * as Comlink from 'comlink'
import init, { engine_version, rpc } from '../wasm/flowstate.js'

let ready: Promise<void> | null = null

/** Load the wasm module. Safari can reject streaming instantiation of a revalidated cached response, so fall back to bytes. */
async function boot(): Promise<void> {
  try {
    await init()
  } catch {
    const url = new URL('../wasm/flowstate_bg.wasm', import.meta.url)
    const bytes = await (await fetch(url, { cache: 'reload' })).arrayBuffer()
    await init({ module_or_path: bytes })
  }
}

function ensure(): Promise<void> {
  ready ??= boot().catch((e) => {
    ready = null
    throw e
  })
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
