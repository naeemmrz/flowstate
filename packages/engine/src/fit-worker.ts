/// <reference lib="webworker" />
import init, { analysis_fit } from '../wasm/flowstate.js'
import { isWasmTrap } from './trap'

/**
 * Dedicated worker for analysis fits, so the main engine worker keeps serving gating while a run
 * computes. Stateless: it receives features and returns outputs. Cancel = terminate this worker.
 */
let ready: Promise<void> | null = null

async function boot(): Promise<void> {
  try {
    await init()
  } catch {
    const url = new URL('../wasm/flowstate_bg.wasm', import.meta.url)
    const bytes = await (await fetch(url, { cache: 'reload' })).arrayBuffer()
    await init({ module_or_path: bytes })
  }
}

export type FitMessage =
  | { id: number; type: 'progress'; p: number }
  | { id: number; type: 'done'; json: string; bin: Uint8Array }
  | { id: number; type: 'error'; message: string; trap?: boolean }

const post = (m: FitMessage, transfer: Transferable[] = []) =>
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer)

self.onmessage = async (
  e: MessageEvent<{ id: number; json: string; bin: Uint8Array; boot?: boolean }>,
) => {
  const { id, json, bin } = e.data
  if (e.data.boot) {
    // preload: load the wasm now, while the network is there
    ready ??= boot().catch((err) => {
      ready = null
      throw err
    })
    await ready.catch(() => undefined)
    return
  }
  try {
    ready ??= boot()
    try {
      await ready
    } catch (err) {
      throw new Error(
        `Could not load the analysis engine (offline?). Check the connection and run again. (${err instanceof Error ? err.message : String(err)})`,
      )
    }
    const out = analysis_fit(json, bin, (p: number) => post({ id, type: 'progress', p }))
    const r = { json: out.json, bin: out.bin }
    out.free()
    post({ id, type: 'done', ...r }, [r.bin.buffer])
  } catch (err) {
    ready = null
    post({
      id,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      trap: isWasmTrap(err),
    })
  }
}
