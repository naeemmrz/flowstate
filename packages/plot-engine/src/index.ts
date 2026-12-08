/**
 * Plot engine: framework-free plot maths (scale mapping, density imaging, contours, gate geometry,
 * hit testing) plus a backend probe. Rendering to canvas/SVG is done by the UI layer.
 */
export * from './colors'
export * from './density'
export * from './labels'
export * from './magnetic'
export * from './mapper'
export * from './markers'
export * from './offscale'
export * from './shapes'
export * from './ticks'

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
