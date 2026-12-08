import { RpcEngine } from './rpc-engine'
import { ENGINE_CRASHED, ENGINE_CRASHED_RUN, ENGINE_RESTARTED } from './trap'
import type { AnalysisRunOptions, RpcOut, Transport } from './types'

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

/** A `Channel` of `@tauri-apps/api/core` carrying fit progress (sent as `__CHANNEL__:<id>`). */
export interface ProgressChannel {
  onmessage: (p: number) => void
  toJSON(): string
}
export type MakeChannel = (onmessage: (p: number) => void) => ProgressChannel

/** Error prefixes of apps/desktop/src-tauri/src/lib.rs (`PANICKED`, `RESTARTED`). */
const PANICKED = 'engine panic: '
const RESTARTED = 'engine restarted: '
const text = (e: unknown) => (e instanceof Error ? e.message : String(e))

let fitSeq = 0

export class TauriTransport implements Transport {
  readonly kind = 'tauri' as const
  private restartListeners = new Set<() => void>()
  /**
   * `session` names this page's engine state in the native process: each of FlowState's tabs has
   * its own samples and runs, so two tabs never see (or wait on) each other's data. `channel`
   * makes the progress channel of an analysis fit; without one, runs are a single `run_analysis`.
   */
  constructor(
    private readonly invoke: Invoke,
    private readonly session = 'main',
    channel?: MakeChannel,
  ) {
    if (channel) this.fit = (json, bin, opts) => this.fitNative(json, bin, opts, channel)
  }
  engineVersion() {
    return this.invoke<string>('engine_version')
  }
  onRestart(cb: () => void) {
    this.restartListeners.add(cb)
    return () => void this.restartListeners.delete(cb)
  }
  async rpc(method: string, json: string, bin?: Uint8Array): Promise<RpcOut> {
    let res: ArrayBuffer
    try {
      res = await this.invoke<ArrayBuffer>('rpc', frame(json, bin ?? new Uint8Array(0)), {
        headers: { 'x-method': method, 'x-session': this.session },
      })
    } catch (e) {
      const m = text(e)
      // a panic dropped this tab's engine state (the native side started a fresh one): like the
      // browser after a trap, listeners reload the samples
      if (m.startsWith(PANICKED)) {
        console.error(m)
        for (const cb of [...this.restartListeners]) cb()
        throw new Error(ENGINE_CRASHED)
      }
      if (m.startsWith(RESTARTED)) throw new Error(ENGINE_RESTARTED)
      throw e instanceof Error ? e : new Error(m)
    }
    return unframe(res)
  }
  readonly fit?: NonNullable<Transport['fit']>
  /**
   * The fit runs natively on a thread of its own, outside this tab's engine session (gating keeps
   * answering). Progress streams over a channel; Cancel settles at once and tells the native fit
   * to stop at its next progress check (its result is dropped).
   */
  private fitNative(
    json: string,
    bin: Uint8Array,
    opts: AnalysisRunOptions,
    makeChannel: MakeChannel,
  ): Promise<RpcOut> {
    const cancelled = () => new Error('Run cancelled.')
    if (opts.signal?.aborted) return Promise.reject(cancelled())
    const run = `${this.session}:${Date.now().toString(36)}:${++fitSeq}`
    let settled = false
    const channel = makeChannel((p) => {
      if (!settled) opts.onProgress?.(p)
    })
    return new Promise<RpcOut>((resolve, reject) => {
      const done = () => {
        settled = true
        opts.signal?.removeEventListener('abort', onAbort)
        channel.onmessage = () => undefined
      }
      const onAbort = () => {
        if (settled) return
        done()
        void this.invoke('analysis_cancel', { run }).catch(() => undefined)
        reject(cancelled())
      }
      opts.signal?.addEventListener('abort', onAbort)
      this.invoke<ArrayBuffer>('analysis_fit', frame(json, bin), {
        headers: { 'x-run': run, 'x-channel': channel.toJSON() },
      }).then(
        (res) => {
          if (settled) return
          done()
          resolve(unframe(res))
        },
        (e) => {
          if (settled) return
          done()
          const m = text(e)
          // the fit holds no engine state: only this run is lost
          if (m.startsWith(PANICKED)) {
            console.error(m)
            reject(new Error(ENGINE_CRASHED_RUN))
          } else reject(e instanceof Error ? e : new Error(m))
        },
      )
    })
  }
  dispose() {}
}

/** Desktop engine: every call is a Tauri command executed natively. */
export class TauriEngine extends RpcEngine {
  /** Rejects when the native side does not answer (within `probeMs`). */
  static async create(session?: string, probeMs = 15_000): Promise<TauriEngine> {
    const { invoke, Channel } = await import('@tauri-apps/api/core')
    await Promise.race([
      invoke('engine_version'),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('native engine did not answer')), probeMs),
      ),
    ])
    const channel: MakeChannel = (onmessage) => new Channel<number>(onmessage)
    return new TauriEngine(new TauriTransport(invoke as Invoke, session, channel))
  }
}
