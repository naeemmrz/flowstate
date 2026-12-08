import type { Tick } from '@flowstate/schemas'

export interface LaidTick extends Tick {
  px: number
  /** Draw the label (false for crowded majors and all minors). */
  labelled: boolean
}

const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹'

/** The power of a decade label ("10⁴" → 4, "-10³" → 3, "1" → 0, "10" → 1), null otherwise. */
function decadeOf(label: string): number | null {
  const l = label.replace(/^[-−]/, '')
  if (l === '1') return 0
  if (l === '10') return 1
  const m = /^10([⁰¹²³⁴⁵⁶⁷⁸⁹]+)$/.exec(l)
  if (!m) return null
  return Number([...(m[1] as string)].map((c) => SUP.indexOf(c)).join(''))
}

/** "m × 10^k" as a tick label: a plain number up to 900, else "2×10⁴" (negative with "-"). */
function decadeLabel(m: number, k: number, negative: boolean): string {
  const sign = negative ? '-' : ''
  if (k <= 2) return `${sign}${m * 10 ** k}`
  const sup = [...String(k)].map((d) => SUP[Number(d)]).join('')
  return `${sign}${m}×10${sup}`
}

/**
 * Labels for the minor ticks of a decade axis (log-like scales, whose minors sit at 2…9 × 10^k
 * between the decade majors), worked out from the majors beside them: counted down from the
 * decade above (9, 8, …) or, past the last major, up from the decade below (2, 3, …).
 */
function minorLabels(ticks: Tick[]): Map<Tick, { label: string; m: number }> {
  const out = new Map<Tick, { label: string; m: number }>()
  const sorted = [...ticks].sort((a, b) => a.value - b.value)
  const majors = sorted
    .map((t, i) => ({ i, k: t.major ? decadeOf(t.label) : null, neg: /^[-−]/.test(t.label) }))
    .filter((x) => x.k !== null) as { i: number; k: number; neg: boolean }[]
  if (majors.length === 0) return out
  // runs of minors between majors (or the ends)
  const bounds = [-1, ...sorted.flatMap((t, i) => (t.major ? [i] : [])), sorted.length]
  for (let b = 0; b + 1 < bounds.length; b++) {
    const lo = bounds[b] as number
    const hi = bounds[b + 1] as number
    const run = sorted.slice(lo + 1, hi)
    if (run.length === 0) continue
    const below = majors.find((x) => x.i === lo)
    const above = majors.find((x) => x.i === hi)
    // positive side: magnitude grows with the value; negative side: it shrinks
    const neg = (below ?? above)?.neg ?? false
    const big = neg ? below : above // the larger-magnitude major beside the run
    const small = neg ? above : below
    // in order of growing magnitude
    const byMag = neg ? [...run].reverse() : run
    if (big) {
      // counted down from the decade above: 9, 8, … × 10^(k-1)
      for (const [j, t] of [...byMag].reverse().entries()) {
        const m = 9 - j
        if (m < 2) break
        out.set(t, { label: decadeLabel(m, big.k - 1, neg), m })
      }
    } else if (small) {
      for (const [j, t] of byMag.entries()) {
        const m = 2 + j
        if (m > 9) break
        out.set(t, { label: decadeLabel(m, small.k, neg), m })
      }
    }
  }
  return out
}

/**
 * Position ticks and hide labels that would collide. Majors are labelled left to right keeping at
 * least `minLabelGap` pixels between labels; minor ticks are dropped when they are < 4px apart.
 * When fewer than two majors are labelled (a log-like axis zoomed in within a decade or two),
 * minor ticks are labelled too ("2×10⁴", "5×10⁴" first), so the axis can still be read.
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
  if (out.filter((t) => t.labelled).length >= 2) return out
  const names = minorLabels(ticks)
  if (names.size === 0) return out
  const named = out.filter((t) => !t.major)
  const at = (t: LaidTick) =>
    [...names.entries()].find(([k]) => Math.abs(k.value - t.value) < 1e-12)?.[1] ?? null
  const gap = minLabelGap + 8
  const used = out.filter((t) => t.labelled).map((t) => t.px)
  const cands = named.map((t) => ({ t, n: at(t) }))
  // 2 and 5 of each decade first (as a 1-2-5 linear axis); the others only when still short of two
  for (const pick of [(m: number) => m === 2 || m === 5, () => true]) {
    if (used.length >= 2) break
    for (const { t, n } of cands) {
      if (!n || t.labelled || !pick(n.m) || used.some((u) => Math.abs(u - t.px) < gap)) continue
      t.labelled = true
      t.label = n.label
      used.push(t.px)
    }
  }
  return out
}
