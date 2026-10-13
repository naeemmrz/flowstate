/** Pixel box of the plotting area inside its SVG/canvas, and the scale-space window it shows. */
export interface PlotBox {
  x: number
  y: number
  w: number
  h: number
}
export type Pt = [number, number]
export type Range = [number, number]

export interface Mapper {
  box: PlotBox
  xr: Range
  yr: Range
  /** scale value -> pixel */
  px(v: number): number
  py(v: number): number
  /** pixel -> scale value */
  vx(p: number): number
  vy(p: number): number
  toPx(p: Pt): Pt
  toVal(p: Pt): Pt
}

/** y grows upward in scale space, downward in pixels. */
export function makeMapper(box: PlotBox, xr: Range, yr: Range): Mapper {
  const dx = xr[1] - xr[0] || 1
  const dy = yr[1] - yr[0] || 1
  const px = (v: number) => box.x + ((v - xr[0]) / dx) * box.w
  const py = (v: number) => box.y + box.h - ((v - yr[0]) / dy) * box.h
  const vx = (p: number) => xr[0] + ((p - box.x) / box.w) * dx
  const vy = (p: number) => yr[0] + ((box.y + box.h - p) / box.h) * dy
  return {
    box,
    xr,
    yr,
    px,
    py,
    vx,
    vy,
    toPx: ([x, y]) => [px(x), py(y)],
    toVal: ([x, y]) => [vx(x), vy(y)],
  }
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function insideBox(box: PlotBox, x: number, y: number): boolean {
  return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h
}
