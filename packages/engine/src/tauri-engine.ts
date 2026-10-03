import { FcsSummary } from '@flowstate/schemas'
import type { Engine } from './types'

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

/** Desktop transport: every call is a Tauri command executed natively. */
export class TauriEngine implements Engine {
  readonly kind = 'tauri' as const
  constructor(private readonly invoke: Invoke) {}

  static async create(): Promise<TauriEngine> {
    const { invoke } = await import('@tauri-apps/api/core')
    return new TauriEngine(invoke as Invoke)
  }
  engineVersion() {
    return this.invoke<string>('engine_version')
  }
  hello(name: string) {
    return this.invoke<string>('hello', { name })
  }
  async summarizeFcs(bytes: Uint8Array) {
    return FcsSummary.parse(await this.invoke('summarize_fcs', { bytes: Array.from(bytes) }))
  }
  dispose() {}
}
