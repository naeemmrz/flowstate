/** Perceptually uniform viridis via the Zucker polynomial fit; 256-entry RGB lookup table. */
const C = [
  [0.2777273272234177, 0.005407344544966578, 0.3340998053353061],
  [0.1050930431085774, 1.404613529898575, 1.384590162594685],
  [-0.3308618287255563, 0.214847559468213, 0.09509516302823659],
  [-4.634230498983486, -5.799100973351585, -19.33244095627987],
  [6.228269936347081, 14.17993336680509, 56.69055260068105],
  [4.776384997670288, -13.74514537774601, -65.35303263337234],
  [-5.435455855934631, 4.645852612178535, 26.3124352495832],
] as const

export function viridis(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t))
  const out: [number, number, number] = [0, 0, 0]
  for (let ch = 0; ch < 3; ch++) {
    let v = 0
    for (let k = C.length - 1; k >= 0; k--) v = v * x + (C[k]?.[ch] ?? 0)
    out[ch] = Math.round(Math.min(1, Math.max(0, v)) * 255)
  }
  return out
}

/** RGB triples, index 0..255. */
export function makeLut(fn: (t: number) => [number, number, number] = viridis): Uint8Array {
  const lut = new Uint8Array(256 * 3)
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = fn(i / 255)
    lut[i * 3] = r
    lut[i * 3 + 1] = g
    lut[i * 3 + 2] = b
  }
  return lut
}
export const VIRIDIS_LUT = makeLut()

/** Okabe-Ito colour-blind-safe categorical palette (black omitted). Gate colours are assigned in this fixed order. */
export const OKABE_ITO = [
  '#E69F00',
  '#56B4E9',
  '#009E73',
  '#F0E442',
  '#0072B2',
  '#D55E00',
  '#CC79A7',
  '#999999',
] as const

export const gateColor = (index: number): string =>
  OKABE_ITO[((index % OKABE_ITO.length) + OKABE_ITO.length) % OKABE_ITO.length] ?? '#999999'
