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
/** FlowJo's legacy blue-to-red pseudocolour ramp. */
const RAINBOW: Stops = [
  '#1a1aa6',
  '#1f5bff',
  '#12c4ff',
  '#17e58a',
  '#9be61c',
  '#f5d90a',
  '#ff8a00',
  '#e8260c',
  '#8a0000',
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

export const COLOR_MAP_LABELS: Record<ColorMapName, string> = {
  viridis: 'Viridis',
  inferno: 'Inferno',
  cividis: 'Cividis',
  rainbow: 'Legacy rainbow',
  grayscale: 'Grayscale (print)',
  flowstate: 'FlowState',
}

export function colorMapFn(name: ColorMapName): (t: number) => [number, number, number] {
  switch (name) {
    case 'viridis':
      return viridis
    case 'inferno':
      return ramp(INFERNO)
    case 'cividis':
      return ramp(CIVIDIS)
    case 'rainbow':
      return ramp(RAINBOW)
    case 'grayscale':
      return ramp(GRAYSCALE)
    case 'flowstate':
      return ramp(FLOWSTATE)
  }
}

const luts = new Map<ColorMapName, Uint8Array>()
/** 256-entry RGB lookup table (cached). */
export function colorMapLut(name: ColorMapName): Uint8Array {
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
