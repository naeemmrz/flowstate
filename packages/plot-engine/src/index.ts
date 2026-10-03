/**
 * Plot engine: WebGPU-first density binning with a WebGL2 fallback and a deterministic
 * Rust/Canvas2D path for export. Lands in M1; this module only probes the backend for now.
 */
export type PlotBackend = 'webgpu' | 'webgl2' | 'canvas2d'

export async function detectBackend(): Promise<PlotBackend> {
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const adapter = await (navigator as Navigator & { gpu: GPU }).gpu.requestAdapter()
      if (adapter) return 'webgpu'
    } catch {
      /* fall through */
    }
  }
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas')
    if (c.getContext('webgl2')) return 'webgl2'
  }
  return 'canvas2d'
}
