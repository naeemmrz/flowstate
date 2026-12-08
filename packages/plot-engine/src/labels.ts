import type { Pt } from './mapper'
import { stainMarker } from './markers'
import type { LabelBox } from './offscale'

// ---------- gate labels: fitting and keeping clear of lines and handles ----------

/** Pixels per character of the plot label font (11.5px medium), as the UI estimates widths. */
export const LABEL_CHAR_PX = 6.6

/**
 * Width of a text in characters, an ellipsis counting as two: it is about as wide as two letters,
 * so a cut that hides only two characters saves no room ("…3⁻" is as wide as "CD3⁻").
 */
export const textUnits = (text: string): number => {
  let n = 0
  for (const c of text) n += c === '…' ? 2 : 1
  return n
}

/** Estimated pixel width of a plot label. */
export const labelWidth = (text: string): number => textUnits(text) * LABEL_CHAR_PX + 4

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
 * rest as "…" ("CD3+ CD4+ …"), then each marker cut ("…45RA+ …", "Heli…− FoxP3+"), and last
 * the number of a numbered marker or the first letters of a named one ("3+ 4− …", "Hel− Fox+"),
 * which is always returned. Dropped words always
 * leave a "…", so a shortened name never reads as the plain markers (another population's name).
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
  const join = (stem: (s: string) => string) =>
    units
      .filter((u, i) => u !== null || units[i - 1] !== null)
      .map((u) => (u ? `${stem(u.stem)}${u.sign}` : '…'))
      .join(' ')
  const forms = [join((s) => s)]
  const longest = Math.max(...marks.map((u) => u.stem.length))
  // a marker is cut only when that hides three characters or more (an "…" is as wide as two).
  // Numbered markers (CD127, CD45RA, CCR7) keep their end, and are never cut inside their number:
  // "CD127" cut to "…27" would read as another marker (CD27). Named ones (Helios, FoxP3, Ki67)
  // keep their start: "…3+" says nothing, "Fox…+" does.
  const numbered = (s: string) => /^[A-Z]{1,4}\d/.test(s)
  const tail = (s: string, k: number) => {
    let i = s.length - k
    while (i > 0 && /\d/.test(s[i] as string) && /\d/.test(s[i - 1] as string)) i--
    return s.slice(i)
  }
  for (let k = longest - 3; k >= 1; k--)
    forms.push(
      join((s) => {
        if (numbered(s)) {
          const t = tail(s, k)
          return s.length >= t.length + 3 ? `…${t}` : s
        }
        const h = s.slice(0, Math.max(3, k))
        return s.length >= h.length + 3 ? `${h}…` : s
      }),
    )
  // last resort: a numbered marker from its number ("25+ 127− 45RA+"), a named one its first letters
  forms.push(join((s) => (numbered(s) ? s.slice(s.search(/\d/)) : s.slice(0, 3))))
  return [...new Set(forms)]
}

/**
 * A signed name with each signed term reduced to its marker when it is a stain label
 * ("Helios-PE-A− FoxP3-Alexa Fluor™ 647-A+" → "Helios− FoxP3+"); other names are returned as they are.
 */
export function markerSigned(name: string): string {
  let out = ''
  let last = 0
  let changed = false
  for (const { at, sign } of nameSigns(name)) {
    const chunk = name.slice(last, at)
    const lead = /^\s*/.exec(chunk)?.[0] ?? ''
    const term = chunk.slice(lead.length)
    const m = term ? stainMarker(term) : term
    if (m !== term && m) changed = true
    out += lead + (m || term) + name.slice(at, at + sign.length)
    last = at + sign.length
  }
  return changed ? out + name.slice(last) : name
}

/**
 * `name` shortened in the middle until `fits` says it fits, never losing a + / − sign: when a
 * middle cut would drop or break a marker's sign the name falls back to its signed markers
 * ("CD3+ CD4+ …", then "…3+ …4+ …", "3+ 4+ …"), the last of which is used even when it does not
 * fit. Without signs, at least `minChars` characters stay. A shortening that saves no room
 * ("Ga… 1" for "Gate 1") is never made: the name stays whole.
 */
export function shortenSigned(name: string, fits: (s: string) => boolean, minChars = 5): string {
  if (fits(name)) return name
  // stain names first lose their fluorochrome and channel: "Helios-PE-A− FoxP3-AF647-A+" → "Helios− FoxP3+"
  const compact = markerSigned(name)
  if (compact !== name) return shortenSigned(compact, fits, minChars)
  const whole = textUnits(name)
  const gains = (s: string) => textUnits(s) < whole
  const chars = [...name]
  const cut = (k: number) => {
    const tail = Math.ceil(k / 2)
    return `${chars.slice(0, k - tail).join('')}…${chars.slice(chars.length - tail).join('')}`
  }
  const key = signKey(name)
  if (!key) {
    const least = Math.max(2, minChars - 1)
    if (chars.length <= least + 1) return name
    for (let k = chars.length - 1; k > least; k--) if (gains(cut(k)) && fits(cut(k))) return cut(k)
    return gains(cut(least)) ? cut(least) : name
  }
  const forms = signedForms(name)
  let form = forms.find((f) => gains(f) && fits(f)) ?? (forms[forms.length - 1] as string)
  // words after the markers: their end shows after the "…" ("CD3+ CD4+ …memory subset")
  const first = forms[0] as string
  if (form === first && first.endsWith('…')) {
    const signs = nameSigns(name)
    const last = signs[signs.length - 1]
    const rest = last ? [...name.slice(last.at + last.sign.length).trim()] : []
    for (let t = rest.length - 3; t >= 3; t--) {
      const c = `${first}${rest
        .slice(rest.length - t)
        .join('')
        .trimStart()}`
      if (gains(c) && fits(c)) {
        form = c
        break
      }
    }
  }
  // a middle cut that keeps every sign and more of the name than the marker form wins
  for (let k = chars.length - 1; k > [...form].length; k--) {
    const c = cut(k)
    if (gains(c) && fits(c) && signKey(c) === key) return c
  }
  return gains(form) ? form : name
}

/**
 * `name` shortened as {@link shortenSigned} does, but never to a text that `taken` reports (the
 * name or label of another population shown beside it): it then keeps more of the name, and
 * stays whole when no shorter text is free.
 */
export function shortenDistinct(
  name: string,
  fits: (s: string) => boolean,
  taken: (s: string) => boolean,
  minChars = 5,
): string {
  const short = shortenSigned(name, fits, minChars)
  if (short === name || !taken(short)) return short
  const other = shortenSigned(name, (s) => fits(s) && !taken(s), minChars)
  if (!taken(other)) return other
  // nothing free in the room: the shortest free text that keeps more of the name
  const whole = textUnits(name)
  for (let n = textUnits(short) + 1; n < whole; n++) {
    const t = shortenSigned(name, (s) => textUnits(s) <= n && !taken(s), minChars)
    if (t !== name && !taken(t) && textUnits(t) <= n) return t
  }
  return name
}

/**
 * A gate's name fitted to `width` pixels beside its `suffix` (the percentage): shortened in the
 * middle, so a long name does not run across the plot. Marker signs are never cut away (they
 * tell quadrants apart), so a signed name can stay a little wider; a name without signs keeps
 * `minChars` characters at least.
 */
export function fitLabel(
  name: string,
  suffix: string,
  width: number,
  minChars = 12,
  taken?: (s: string) => boolean,
): string {
  const chars = Math.floor((width - 4) / LABEL_CHAR_PX) - suffix.length - 2
  const fits = (s: string) => textUnits(s) <= chars
  return taken ? shortenDistinct(name, fits, taken, minChars) : shortenSigned(name, fits, minChars)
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

type Near = { boxes?: LabelBox[]; segments?: [Pt, Pt][]; pts?: Pt[]; r?: number }

/** Shift to the nearest clear spot within `reach`, or null when there is none. */
function spotFor(
  box: LabelBox,
  near: Near,
  top: number,
  bottom: number,
  step: number,
  reach: number,
): number | null {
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
  for (let d = step; d <= reach; d += step) {
    if (clear(d)) return d
    if (clear(-d)) return -d
  }
  return null
}

/**
 * Vertical shift to the nearest spot (downward first) where a label box meets none of `boxes`
 * (other labels), `segments` (a selected gate's edges) or round `pts` of radius `r` (its handles),
 * inside [top, bottom]. `soft` lines (other gates' edges, quadrant lines) are kept clear too when
 * a spot within `softReach` allows it; otherwise the label may cross them, never another label.
 * 0 when the box is clear already or no clear spot exists.
 */
export function freeSpot(
  box: LabelBox,
  near: Near & { soft?: [Pt, Pt][]; softReach?: number },
  top: number,
  bottom: number,
  step = 2,
): number {
  if (near.soft?.length) {
    const segments = [...(near.segments ?? []), ...near.soft]
    const d = spotFor(box, { ...near, segments }, top, bottom, step, near.softReach ?? 48)
    if (d !== null) return d
  }
  const d = spotFor(box, near, top, bottom, step, bottom - top)
  if (d !== null) return d
  // nowhere clear of everything: at least clear of the other labels
  if (near.segments?.length || near.pts?.length)
    return spotFor(box, { boxes: near.boxes ?? [] }, top, bottom, step, bottom - top) ?? 0
  return 0
}

/**
 * Whether a shortened name still begins as the name does: its first marker or word is not cut
 * ("CD25+ …" and "Hel− Fox+" do; "25+ 127−" and "…3+ …4+" do not).
 */
export function keepsStart(short: string, name: string): boolean {
  const head = (s: string) => [...s].slice(0, 3).join('')
  return head(short) === head(name) && !short.startsWith('…')
}

/**
 * `name` cut from its end ("CD25+ CD1…") until `fits` says it fits, keeping at least `minChars`
 * characters; the shortest such cut when none fits.
 */
export function startCut(name: string, fits: (s: string) => boolean, minChars = 3): string {
  if (fits(name)) return name
  const chars = [...name]
  let k = chars.length - 1
  for (; k > minChars; k--) {
    const c = `${chars.slice(0, k).join('').trimEnd()}…`
    if (fits(c)) return c
  }
  return `${chars.slice(0, Math.min(chars.length, minChars)).join('').trimEnd()}…`
}
