import { makeLut, viridis } from '@flowstate/plot-engine'
import type { ColorMapName } from '@flowstate/state'

type Stops = readonly string[]

const INFERNO: Stops = [
  '#000004',
  '#160b39',
  '#420a68',
  '#6a176e',
  '#932667',
  '#bc3754',
  '#dd513a',
  '#f37819',
  '#fca50a',
  '#fcffa4',
]
const MAGMA: Stops = [
  '#000004',
  '#140e36',
  '#3b0f70',
  '#641a80',
  '#8c2981',
  '#b73779',
  '#de4968',
  '#f7705c',
  '#fe9f6d',
  '#fecf92',
  '#fcfdbf',
]
const PLASMA: Stops = [
  '#0d0887',
  '#46039f',
  '#7201a8',
  '#9c179e',
  '#bd3786',
  '#d8576b',
  '#ed7953',
  '#fb9f3a',
  '#fdca26',
  '#f0f921',
]
const TURBO: Stops = [
  '#30123b',
  '#4662d7',
  '#36aaf9',
  '#1ae4b6',
  '#72fe5e',
  '#c7ef34',
  '#faba39',
  '#f66b19',
  '#cb2a04',
  '#7a0403',
]
/** The blue, green, yellow, red scale that cytometry programs such as FlowJo use for pseudocolour plots. */
const PSEUDOCOLOR: Stops = [
  '#1b2fd0',
  '#1e8cf0',
  '#17c9c2',
  '#3fd94e',
  '#f2e21d',
  '#ff9c1a',
  '#e6261f',
]
const CIVIDIS: Stops = [
  '#00204d',
  '#00336f',
  '#39486b',
  '#575c6e',
  '#707173',
  '#8a8779',
  '#a69d75',
  '#c4b56c',
  '#e4cf5b',
  '#ffea46',
]
/** Logo palette: deep blue through teal and green to gold, orange and magenta; visible on navy. */
const FLOWSTATE: Stops = [
  '#2b5fb8',
  '#1497c2',
  '#2ee6d6',
  '#6fe08a',
  '#d8e04a',
  '#f2c14e',
  '#ff8a3d',
  '#ff4fa3',
]
/** Light grey to black: dense regions print dark on white paper. */
const GRAYSCALE: Stops = ['#d4d4d4', '#9a9a9a', '#5c5c5c', '#000000']

const hex = (h: string): [number, number, number] => [
  Number.parseInt(h.slice(1, 3), 16),
  Number.parseInt(h.slice(3, 5), 16),
  Number.parseInt(h.slice(5, 7), 16),
]

function ramp(stops: Stops): (t: number) => [number, number, number] {
  const rgb = stops.map(hex)
  return (t) => {
    const x = Math.min(1, Math.max(0, t)) * (rgb.length - 1)
    const i = Math.min(rgb.length - 2, Math.floor(x))
    const f = x - i
    const a = rgb[i] as [number, number, number]
    const b = rgb[i + 1] as [number, number, number]
    return [
      Math.round(a[0] + (b[0] - a[0]) * f),
      Math.round(a[1] + (b[1] - a[1]) * f),
      Math.round(a[2] + (b[2] - a[2]) * f),
    ]
  }
}

/** Colour maps offered in pickers (the retired `rainbow` is not among them). */
export const COLOR_MAP_LABELS: Record<Exclude<ColorMapName, 'rainbow'>, string> = {
  viridis: 'Viridis',
  pseudocolor: 'Pseudocolour (blue to red)',
  inferno: 'Inferno',
  magma: 'Magma',
  plasma: 'Plasma',
  turbo: 'Turbo',
  cividis: 'Cividis',
  grayscale: 'Greyscale (print)',
  flowstate: 'FlowState',
}

/**
 * The retired `rainbow` (old projects and settings) reads as `flowstate`; a name this version does
 * not know (a project from a newer one) reads as `viridis`.
 */
export const normalizeColorMap = (name: ColorMapName): Exclude<ColorMapName, 'rainbow'> =>
  name === 'rainbow' ? 'flowstate' : Object.hasOwn(COLOR_MAP_LABELS, name) ? name : 'viridis'

/** Picker label of a colour map. */
export const colorMapLabel = (name: ColorMapName): string =>
  COLOR_MAP_LABELS[normalizeColorMap(name)]

export function colorMapFn(map: ColorMapName): (t: number) => [number, number, number] {
  const name = normalizeColorMap(map)
  switch (name) {
    case 'viridis':
      return viridis
    case 'inferno':
      return ramp(INFERNO)
    case 'magma':
      return ramp(MAGMA)
    case 'plasma':
      return ramp(PLASMA)
    case 'turbo':
      return ramp(TURBO)
    case 'pseudocolor':
      return ramp(PSEUDOCOLOR)
    case 'cividis':
      return ramp(CIVIDIS)
    case 'grayscale':
      return ramp(GRAYSCALE)
    case 'flowstate':
      return ramp(FLOWSTATE)
  }
}

const luts = new Map<string, Uint8Array>()
/** 256-entry RGB lookup table (cached). */
export function colorMapLut(map: ColorMapName): Uint8Array {
  const name = normalizeColorMap(map)
  let l = luts.get(name)
  if (!l) {
    l = makeLut(colorMapFn(name))
    luts.set(name, l)
  }
  return l
}

/** Colour of the dot/point marks for a map: a mid-ramp tone that reads on white. */
export function dotColor(name: ColorMapName): string {
  const [r, g, b] = colorMapFn(name)(0.25)
  return `rgb(${r},${g},${b})`
}

/** Line/fill colours of `n` contour levels: one ink colour, or stepped along the colour map. */
export function contourColors(
  colorBy: 'single' | 'level',
  map: ColorMapName,
  n: number,
  ink: string,
): string[] {
  if (colorBy !== 'level') return Array.from({ length: n }, () => ink)
  const f = colorMapFn(map)
  return Array.from({ length: n }, (_, i) => {
    const [r, g, b] = f(0.12 + 0.88 * (i / Math.max(1, n - 1)))
    return `rgb(${r},${g},${b})`
  })
}

/** Opacity of each stacked fill layer: the densest core ends up dark without hiding the lines. */
export const contourFillAlpha = (colorBy: 'single' | 'level', n: number): number =>
  colorBy === 'level' ? 0.3 : Math.min(0.3, 1.1 / Math.max(1, n))
