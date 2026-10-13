import type { Tick } from '@flowstate/schemas'

export interface LaidTick extends Tick {
  px: number
  /** Draw the label (false for crowded majors and all minors). */
  labelled: boolean
}

/**
 * Position ticks and hide labels that would collide. Majors are labelled left to right keeping at
 * least `minLabelGap` pixels between labels; minor ticks are dropped when they are < 4px apart.
 */
export function layoutTicks(
  ticks: Tick[],
  toPx: (v: number) => number,
  lo: number,
  hi: number,
  minLabelGap = 34,
): LaidTick[] {
  const inRange = ticks
    .filter((t) => t.value >= Math.min(lo, hi) - 1e-9 && t.value <= Math.max(lo, hi) + 1e-9)
    .map((t) => ({ ...t, px: toPx(t.value), labelled: false }))
    .sort((a, b) => a.px - b.px)
  let lastLabel = Number.NEGATIVE_INFINITY
  let lastTick = Number.NEGATIVE_INFINITY
  const out: LaidTick[] = []
  for (const t of inRange) {
    if (t.major) {
      if (t.px - lastLabel >= minLabelGap) {
        t.labelled = true
        lastLabel = t.px
      }
      out.push(t)
      lastTick = t.px
    } else if (t.px - lastTick >= 4) {
      out.push(t)
      lastTick = t.px
    }
  }
  return out
}
