import { FakeEngine } from './fake-engine'
import { RpcEngine } from './rpc-engine'
import { TauriEngine } from './tauri-engine'
import type { Engine, EngineCapabilities, Transport } from './types'
import { WasmEngine } from './wasm-engine'

export { isWasmTrap, OUT_OF_MEMORY, OUT_OF_MEMORY_RUN } from './trap'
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

/**
 * Pick the transport for this runtime: Tauri when embedded in the desktop app, else WASM in a
 * worker. `session` (desktop) keeps this page's native engine state apart from other tabs'.
 */
export async function createEngine(opts: { session?: string } = {}): Promise<Engine> {
  // the desktop's native engine; should it not answer (a tab that can't reach it), the built-in
  // WebAssembly engine does the work instead
  if (isTauri()) return TauriEngine.create(opts.session).catch(() => new WasmEngine())
  return new WasmEngine()
}
