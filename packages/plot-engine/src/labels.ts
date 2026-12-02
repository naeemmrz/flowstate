import type { Pt } from './mapper'
import type { LabelBox } from './offscale'

// ---------- gate labels: fitting and keeping clear of lines and handles ----------

/** Pixels per character of the plot label font (11.5px medium), as the UI estimates widths. */
export const LABEL_CHAR_PX = 6.6

/** Estimated pixel width of a plot label. */
export const labelWidth = (text: string): number => text.length * LABEL_CHAR_PX + 4

/** Text shortened in the middle to at most `max` characters ("CD3+ CD4+ Very…tion Test"). */
export function shortenMiddle(text: string, max: number): string {
  if (text.length <= max || max < 5) return text
  const keep = max - 1
  const tail = Math.ceil(keep / 2)
  return `${text.slice(0, keep - tail)}…${text.slice(text.length - tail)}`
}

/**
 * The marker signs of a name in order ("CD3+ CD4-" → ["+", "−"]): a run of + / - / − right after a
 * letter, digit or ")" that ends the word (or a "+" that runs into the next marker), as the UI
 * raises them. A hyphen inside a name ("HLA-DR") is not a sign.
 */
export function nameSigns(name: string): { at: number; sign: string }[] {
  const out: { at: number; sign: string }[] = []
  const re = /[+\-−]+/g
  for (let m = re.exec(name); m; m = re.exec(name)) {
    const before = name[m.index - 1]
    const after = name[m.index + m[0].length]
    const ends = after === undefined || /[\s/),;\]]/.test(after)
    const joins = m[0].endsWith('+') && after !== undefined && /[A-Za-z(]/.test(after)
    if (!before || !/[A-Za-z0-9)]/.test(before) || !(ends || joins)) continue
    out.push({ at: m.index, sign: m[0].replaceAll('-', '−') })
  }
  return out
}

const signKey = (s: string) =>
  nameSigns(s)
    .map((x) => x.sign)
    .join('|')

/**
 * Shorter forms of a name that keep every marker sign, longest first: the signed markers with the
 * rest as "…" ("CD3+ CD4+ …"), the markers alone, each marker cut to its last characters
 * ("…45RA+"), and last the final character of each ("3+ 4−"), which is always returned.
 */
function signedForms(name: string): string[] {
  const signs = nameSigns(name)
  const units: ({ stem: string; sign: string } | null)[] = []
  let last = 0
  for (const { at, sign } of signs) {
    const before = name.slice(last, at)
    const cut = Math.max(before.lastIndexOf(' '), before.lastIndexOf('/')) + 1
    if (before.slice(0, cut).trim()) units.push(null)
    const stem = before.slice(cut)
    if (stem) units.push({ stem, sign: name.slice(at, at + sign.length) })
    last = at + sign.length
  }
  if (name.slice(last).trim()) units.push(null)
  const marks = units.filter((u) => u !== null)
  const join = (us: typeof units, stem: (s: string) => string) =>
    us
      .filter((u, i) => u !== null || us[i - 1] !== null)
      .map((u) => (u ? `${stem(u.stem)}${u.sign}` : '…'))
      .join(' ')
  const forms = [join(units, (s) => s), join(marks, (s) => s)]
  const longest = Math.max(...marks.map((u) => u.stem.length))
  for (let k = longest - 2; k >= 1; k--)
    forms.push(join(marks, (s) => (s.length > k + 1 ? `…${s.slice(s.length - k)}` : s)))
  forms.push(join(marks, (s) => s.slice(-1)))
  return forms
}

/**
 * `name` shortened in the middle until `fits` says it fits, never losing a + / − sign: when a
 * middle cut would drop or break a marker's sign the name falls back to its signed markers
 * ("CD3+ CD4+ …", then "CD3+ CD4+", "…3+ …4+", "3+ 4+"), the last of which is used even when it
 * does not fit. Without signs, at least `minChars` characters stay.
 */
export function shortenSigned(name: string, fits: (s: string) => boolean, minChars = 5): string {
  if (fits(name)) return name
  const chars = [...name]
  const cut = (k: number) => {
    const tail = Math.ceil(k / 2)
    return `${chars.slice(0, k - tail).join('')}…${chars.slice(chars.length - tail).join('')}`
  }
  const key = signKey(name)
  if (!key) {
    const least = Math.max(2, minChars - 1)
    if (chars.length <= least + 1) return name
    for (let k = chars.length - 1; k > least; k--) if (fits(cut(k))) return cut(k)
    return cut(least)
  }
  const forms = signedForms(name)
  const form = forms.find(fits) ?? (forms[forms.length - 1] as string)
  // a middle cut that keeps every sign and more of the name than the marker form wins
  for (let k = chars.length - 1; k > [...form].length; k--) {
    const c = cut(k)
    if (fits(c) && signKey(c) === key) return c
  }
  return form
}

/**
 * A gate's name fitted to `width` pixels beside its `suffix` (the percentage): shortened in the
 * middle, so a long name does not run across the plot. Marker signs are never cut away (they
 * tell quadrants apart), so a signed name can stay a little wider; a name without signs keeps
 * `minChars` characters at least.
 */
export function fitLabel(name: string, suffix: string, width: number, minChars = 12): string {
  const chars = Math.floor((width - 4) / LABEL_CHAR_PX) - suffix.length - 2
  return shortenSigned(name, (s) => s.length <= chars, minChars)
}

/** The x range of segment a-b inside the horizontal band y0..y1, or null when it misses it. */
function xsInBand(a: Pt, b: Pt, y0: number, y1: number): [number, number] | null {
  const dy = b[1] - a[1]
  let t0 = 0
  let t1 = 1
  if (Math.abs(dy) < 1e-9) {
    if (a[1] < y0 || a[1] > y1) return null
  } else {
    const ta = (y0 - a[1]) / dy
    const tb = (y1 - a[1]) / dy
    t0 = Math.max(0, Math.min(ta, tb))
    t1 = Math.min(1, Math.max(ta, tb))
    if (t0 > t1) return null
  }
  const x0 = a[0] + t0 * (b[0] - a[0])
  const x1 = a[0] + t1 * (b[0] - a[0])
  return [Math.min(x0, x1), Math.max(x0, x1)]
}

/**
 * Pixels free for a label that starts at `from` and runs in `dir` (1 right, -1 left) through the
 * band y0..y1: up to the nearest of `segments` crossing the band (less `gap`), at most `limit`.
 */
export function freeWidth(
  band: { y0: number; y1: number },
  from: number,
  dir: 1 | -1,
  segments: [Pt, Pt][],
  limit: number,
  gap = 6,
): number {
  let free = limit
  for (const [a, b] of segments) {
    const xs = xsInBand(a, b, band.y0, band.y1)
    if (!xs) continue
    // a segment wholly behind the start does not limit the label
    if (dir === 1 ? xs[1] <= from : xs[0] >= from) continue
    const near = dir === 1 ? Math.max(xs[0], from) : Math.min(xs[1], from)
    free = Math.min(free, (near - from) * dir - gap)
  }
  return Math.max(0, free)
}

/**
 * Vertical shift that takes a label box (centred on x, y) clear of round handles of radius `r`
 * centred on `pts`: below the handles it meets first, above them when that would leave
 * [top, bottom]. 0 when the label is clear already.
 */
export function clearOfHandles(
  box: LabelBox,
  pts: Pt[],
  r: number,
  top = Number.NEGATIVE_INFINITY,
  bottom = Number.POSITIVE_INFINITY,
): number {
  const hits = (dy: number) =>
    pts.filter(
      (p) =>
        Math.abs(p[0] - box.x) < box.w / 2 + r && Math.abs(p[1] - (box.y + dy)) < box.h / 2 + r,
    )
  if (hits(0).length === 0) return 0
  const push = (sign: 1 | -1) => {
    let dy = 0
    for (let tries = 0; tries < 6; tries++) {
      const h = hits(dy)
      if (h.length === 0) return dy
      const ys = h.map((p) => p[1])
      const edge = sign === 1 ? Math.max(...ys) : Math.min(...ys)
      dy = edge + sign * (r + box.h / 2 + 1) - box.y
    }
    return dy
  }
  const down = push(1)
  if (box.y + down + box.h / 2 <= bottom) return down
  const up = push(-1)
  return box.y + up - box.h / 2 >= top ? up : down
}

/** True when segment a-b passes through a label box (centred on x, y). */
export function segmentHitsBox(a: Pt, b: Pt, box: LabelBox): boolean {
  const xs = xsInBand(a, b, box.y - box.h / 2, box.y + box.h / 2)
  return !!xs && xs[1] > box.x - box.w / 2 && xs[0] < box.x + box.w / 2
}

/**
 * Vertical shift to the nearest spot (downward first) where a label box meets none of `boxes`
 * (other labels), `segments` (a selected gate's edges) or round `pts` of radius `r` (its handles),
 * inside [top, bottom]. 0 when the box is clear already or no clear spot exists.
 */
export function freeSpot(
  box: LabelBox,
  near: { boxes?: LabelBox[]; segments?: [Pt, Pt][]; pts?: Pt[]; r?: number },
  top: number,
  bottom: number,
  step = 2,
): number {
  const r = near.r ?? 0
  const clear = (dy: number) => {
    const b = { ...box, y: box.y + dy }
    if (b.y - b.h / 2 < top || b.y + b.h / 2 > bottom) return false
    for (const o of near.boxes ?? [])
      if (Math.abs(o.x - b.x) < (o.w + b.w) / 2 && Math.abs(o.y - b.y) < (o.h + b.h) / 2)
        return false
    for (const [p, q] of near.segments ?? []) if (segmentHitsBox(p, q, b)) return false
    for (const p of near.pts ?? [])
      if (Math.abs(p[0] - b.x) < b.w / 2 + r && Math.abs(p[1] - b.y) < b.h / 2 + r) return false
    return true
  }
  if (clear(0)) return 0
  for (let d = step; d <= bottom - top; d += step) {
    if (clear(d)) return d
    if (clear(-d)) return -d
  }
  return 0
}
