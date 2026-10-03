import type { FcsSummary } from '@flowstate/schemas'

/**
 * The one interface the UI talks to. `WasmEngine` (browser, runs in a Worker) and
 * `TauriEngine` (desktop, native) both implement it; the UI never knows which it has.
 */
export interface Engine {
  readonly kind: 'wasm' | 'tauri' | 'fake'
  engineVersion(): Promise<string>
  hello(name: string): Promise<string>
  summarizeFcs(bytes: Uint8Array): Promise<FcsSummary>
  dispose(): void
}

export interface EngineCapabilities {
  crossOriginIsolated: boolean
  hardwareConcurrency: number
  webgpu: boolean
  opfs: boolean
}
