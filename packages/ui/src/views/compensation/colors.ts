const STOPS: [number, number, number][] = [
  [68, 1, 84],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
]

/** Viridis, t in [0,1] -> [r,g,b]. */
export function viridis(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (STOPS.length - 1)
  const i = Math.min(STOPS.length - 2, Math.floor(x))
  const f = x - i
  const a = STOPS[i] as [number, number, number]
  const b = STOPS[i + 1] as [number, number, number]
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]
}

/** Render a row-major count grid (iy = 0 at the bottom) into an RGBA image, sqrt-scaled so sparse regions stay visible. */
export function densityImage(counts: Float32Array, nx: number, ny: number, max: number): ImageData {
  const img = new ImageData(nx, ny)
  const d = img.data
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const c = counts[iy * nx + ix] ?? 0
      const o = ((ny - 1 - iy) * nx + ix) * 4
      if (c <= 0) continue
      const [r, g, b] = viridis(Math.sqrt(c / Math.max(1, max)))
      d[o] = r
      d[o + 1] = g
      d[o + 2] = b
      d[o + 3] = 255
    }
  }
  return img
}
