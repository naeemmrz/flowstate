import { FakeEngine } from './fake-engine'
import { RpcEngine } from './rpc-engine'
import { TauriEngine } from './tauri-engine'
import type { Engine, EngineCapabilities, Transport } from './types'
import { WasmEngine } from './wasm-engine'

export {
  ENGINE_CRASHED,
  ENGINE_CRASHED_RUN,
  ENGINE_RESTARTED,
  isWasmTrap,
  OUT_OF_MEMORY,
  OUT_OF_MEMORY_RUN,
} from './trap'
export type {
  AnalysisInput,
  AnalysisKind,
  AnalysisRequest,
  AnalysisResult,
  AnalysisRunOptions,
  AutoCompControl,
  AutoCompRequest,
  AutoCompResult,
  BeadNormResult,
  ByteSource,
  DebarcodeRequest,
  DebarcodeResult,
  Hist1DRequest,
  Hist2DRequest,
  LoadOptions,
  PointsRequest,
  QcReport,
  StatsRequest,
  WspImport,
} from './types'
export type { Engine, EngineCapabilities, Transport }
export { FakeEngine, RpcEngine, TauriEngine, WasmEngine }

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function detectCapabilities(): EngineCapabilities {
  const g = globalThis as unknown as { crossOriginIsolated?: boolean; navigator?: Navigator }
  return {
    crossOriginIsolated: Boolean(g.crossOriginIsolated),
    hardwareConcurrency: g.navigator?.hardwareConcurrency ?? 1,
    webgpu: typeof navigator !== 'undefined' && 'gpu' in navigator,
    opfs:
      typeof navigator !== 'undefined' &&
      'storage' in navigator &&
      'getDirectory' in navigator.storage,
  }
}

/** Said when the desktop app could not reach its native engine and uses the built-in one. */
export const NATIVE_ENGINE_FALLBACK =
  'The desktop engine did not answer, so this tab uses the built-in (browser) engine: runs are slower and its memory is limited to about 4 GB. Restart FlowState to use the desktop engine.'

/**
 * Pick the transport for this runtime: Tauri when embedded in the desktop app, else WASM in a
 * worker. `session` (desktop) keeps this page's native engine state apart from other tabs'.
 * `onFallback` is told when the desktop's native engine did not answer and the built-in
 * WebAssembly engine does the work instead (with `NATIVE_ENGINE_FALLBACK` and the reason).
 */
export async function createEngine(
  opts: { session?: string; onFallback?: (message: string, reason: unknown) => void } = {},
): Promise<Engine> {
  if (isTauri())
    return TauriEngine.create(opts.session).catch((reason: unknown) => {
      console.warn('native engine unavailable, using the built-in engine:', reason)
      opts.onFallback?.(NATIVE_ENGINE_FALLBACK, reason)
      return new WasmEngine()
    })
  return new WasmEngine()
}
