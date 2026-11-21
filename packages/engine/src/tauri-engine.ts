import { RpcEngine } from './rpc-engine'
import type { RpcOut, Transport } from './types'

type Invoke = <T>(
  cmd: string,
  args?: Record<string, unknown> | ArrayBuffer | Uint8Array,
  options?: { headers: Record<string, string> },
) => Promise<T>

const enc = new TextEncoder()
const dec = new TextDecoder()

/** Frame = u32le json length, json utf-8, then raw binary payload. */
function frame(json: string, bin: Uint8Array): Uint8Array {
  const j = enc.encode(json)
  const out = new Uint8Array(4 + j.length + bin.length)
  new DataView(out.buffer).setUint32(0, j.length, true)
  out.set(j, 4)
  out.set(bin, 4 + j.length)
  return out
}
function unframe(buf: ArrayBuffer): RpcOut {
  const n = new DataView(buf).getUint32(0, true)
  return {
    json: dec.decode(new Uint8Array(buf, 4, n)),
    bin: new Uint8Array(buf.slice(4 + n)),
  }
}

export class TauriTransport implements Transport {
  readonly kind = 'tauri' as const
  /**
   * `session` names this page's engine state in the native process: each of FlowState's tabs has
   * its own samples and runs, so two tabs never see (or wait on) each other's data.
   */
  constructor(
    private readonly invoke: Invoke,
    private readonly session = 'main',
  ) {}
  engineVersion() {
    return this.invoke<string>('engine_version')
  }
  async rpc(method: string, json: string, bin?: Uint8Array): Promise<RpcOut> {
    const res = await this.invoke<ArrayBuffer>('rpc', frame(json, bin ?? new Uint8Array(0)), {
      headers: { 'x-method': method, 'x-session': this.session },
    })
    return unframe(res)
  }
  dispose() {}
}

/** Desktop engine: every call is a Tauri command executed natively. */
export class TauriEngine extends RpcEngine {
  /** Rejects when the native side does not answer (within `probeMs`). */
  static async create(session?: string, probeMs = 15_000): Promise<TauriEngine> {
    const { invoke } = await import('@tauri-apps/api/core')
    await Promise.race([
      invoke('engine_version'),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('native engine did not answer')), probeMs),
      ),
    ])
    return new TauriEngine(new TauriTransport(invoke as Invoke, session))
  }
}
