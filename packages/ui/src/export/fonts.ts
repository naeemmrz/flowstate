/**
 * Fonts embedded in exported figures, so a PDF or SVG looks the same on a machine without the
 * font. The Liberation fonts (SIL OFL, see fonts/LICENSE-Liberation.txt) are metric-compatible with
 * Helvetica/Arial, Times and Courier, the three layout font choices. Text stays text: the PDF gets
 * a subset TrueType font (FontFile2) with a ToUnicode map, the SVG an @font-face with a subset.
 */

export type FontKind = 'sans' | 'serif' | 'mono'

/** Family names the exported files use for the embedded fonts. */
export const EMBED_FAMILY: Record<FontKind, string> = {
  sans: 'FSSans',
  serif: 'FSSerif',
  mono: 'FSMono',
}

const FILES: Record<FontKind, [string, string]> = {
  sans: ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf'],
  serif: ['LiberationSerif-Regular.ttf', 'LiberationSerif-Bold.ttf'],
  mono: ['LiberationMono-Regular.ttf', 'LiberationMono-Bold.ttf'],
}

/** Which embedded font stands in for a CSS font-family list. */
export function fontKind(family: string): FontKind {
  const f = family.toLowerCase()
  const first = f.split(',')[0] ?? f
  if (/mono|courier|consol|menlo/.test(first)) return 'mono'
  if (/sans|helvetica|arial|verdana/.test(first)) return 'sans'
  if (/serif|times|georgia|garamond/.test(first)) return 'serif'
  if (/monospace/.test(f)) return 'mono'
  return /(^|[\s,'"])serif/.test(f) && !/sans-serif/.test(f) ? 'serif' : 'sans'
}

/** File name of a font (also its name in the PDF's virtual file system). */
export const fontFile = (kind: FontKind, bold: boolean): string => FILES[kind][bold ? 1 : 0]

function fontUrl(file: string): string {
  // Spelled out per file so the bundler sees each asset.
  switch (file) {
    case 'LiberationSans-Regular.ttf':
      return new URL('./fonts/LiberationSans-Regular.ttf', import.meta.url).href
    case 'LiberationSans-Bold.ttf':
      return new URL('./fonts/LiberationSans-Bold.ttf', import.meta.url).href
    case 'LiberationSerif-Regular.ttf':
      return new URL('./fonts/LiberationSerif-Regular.ttf', import.meta.url).href
    case 'LiberationSerif-Bold.ttf':
      return new URL('./fonts/LiberationSerif-Bold.ttf', import.meta.url).href
    case 'LiberationMono-Regular.ttf':
      return new URL('./fonts/LiberationMono-Regular.ttf', import.meta.url).href
    default:
      return new URL('./fonts/LiberationMono-Bold.ttf', import.meta.url).href
  }
}

const loaded = new Map<string, Promise<Uint8Array>>()

/** Font file bytes, fetched once. Tests may install bytes with `setFontBytes`. */
export function loadFont(kind: FontKind, bold: boolean): Promise<Uint8Array> {
  const file = fontFile(kind, bold)
  let p = loaded.get(file)
  if (!p) {
    p = fetch(fontUrl(file)).then(async (r) => {
      if (!r.ok) throw new Error(`Font ${file} could not be loaded`)
      return new Uint8Array(await r.arrayBuffer())
    })
    p.catch(() => loaded.delete(file))
    loaded.set(file, p)
  }
  return p
}

export function setFontBytes(kind: FontKind, bold: boolean, bytes: Uint8Array): void {
  loaded.set(fontFile(kind, bold), Promise.resolve(bytes))
}

// ---------- TrueType subsetting ----------

interface Table {
  tag: string
  offset: number
  length: number
}

function tables(font: Uint8Array): Map<string, Table> {
  const dv = new DataView(font.buffer, font.byteOffset, font.byteLength)
  const n = dv.getUint16(4)
  const out = new Map<string, Table>()
  for (let i = 0; i < n; i++) {
    const at = 12 + i * 16
    const tag = String.fromCharCode(...font.subarray(at, at + 4))
    out.set(tag, { tag, offset: dv.getUint32(at + 8), length: dv.getUint32(at + 12) })
  }
  return out
}

/** Glyph ids of code points through the font's Unicode cmap (format 4 or 12). */
export function glyphIds(font: Uint8Array, codes: Iterable<number>): Map<number, number> {
  const dv = new DataView(font.buffer, font.byteOffset, font.byteLength)
  const cmap = tables(font).get('cmap')
  const out = new Map<number, number>()
  if (!cmap) return out
  const n = dv.getUint16(cmap.offset + 2)
  let f4 = -1
  let f12 = -1
  for (let i = 0; i < n; i++) {
    const rec = cmap.offset + 4 + i * 8
    const pid = dv.getUint16(rec)
    const eid = dv.getUint16(rec + 2)
    const sub = cmap.offset + dv.getUint32(rec + 4)
    const fmt = dv.getUint16(sub)
    if (fmt === 12 && (pid === 3 || pid === 0)) f12 = sub
    if (fmt === 4 && ((pid === 3 && eid === 1) || pid === 0)) f4 = sub
  }
  for (const c of codes) {
    let g = 0
    if (f12 >= 0) {
      const groups = dv.getUint32(f12 + 12)
      for (let i = 0; i < groups; i++) {
        const at = f12 + 16 + i * 12
        const s = dv.getUint32(at)
        const e = dv.getUint32(at + 4)
        if (c >= s && c <= e) {
          g = dv.getUint32(at + 8) + (c - s)
          break
        }
      }
    } else if (f4 >= 0 && c <= 0xffff) {
      const segX2 = dv.getUint16(f4 + 6)
      const ends = f4 + 14
      const starts = ends + segX2 + 2
      const deltas = starts + segX2
      const ranges = deltas + segX2
      for (let i = 0; i < segX2 / 2; i++) {
        if (c > dv.getUint16(ends + i * 2)) continue
        const s = dv.getUint16(starts + i * 2)
        if (c < s) break
        const delta = dv.getInt16(deltas + i * 2)
        const ro = dv.getUint16(ranges + i * 2)
        if (ro === 0) g = (c + delta) & 0xffff
        else {
          const gi = dv.getUint16(ranges + i * 2 + ro + (c - s) * 2)
          g = gi === 0 ? 0 : (gi + delta) & 0xffff
        }
        break
      }
    }
    if (g) out.set(c, g)
  }
  return out
}

const checksum = (b: Uint8Array): number => {
  const p = new Uint8Array((b.length + 3) & ~3)
  p.set(b)
  const dv = new DataView(p.buffer)
  let s = 0
  for (let i = 0; i < p.length; i += 4) s = (s + dv.getUint32(i)) >>> 0
  return s
}

/** Tables kept in a subset (layout, kerning and signature tables are dropped). */
const KEEP = ['OS/2', 'cmap', 'cvt ', 'fpgm', 'gasp', 'glyf', 'head', 'hhea', 'hmtx', 'loca']
const KEEP_REST = ['maxp', 'name', 'post', 'prep']

/**
 * A TrueType font keeping only the outlines of the given characters (plus .notdef and the parts of
 * composite glyphs). Glyph ids and metrics stay, unused outlines become empty, so the cmap and
 * hmtx are reused as they are. Fonts that are not TrueType come back unchanged.
 */
export function subsetTtf(font: Uint8Array, text: string): Uint8Array {
  const t = tables(font)
  const head = t.get('head')
  const loca = t.get('loca')
  const glyf = t.get('glyf')
  const maxp = t.get('maxp')
  if (!head || !loca || !glyf || !maxp) return font
  const dv = new DataView(font.buffer, font.byteOffset, font.byteLength)
  const longLoca = dv.getInt16(head.offset + 50) === 1
  const nGlyphs = dv.getUint16(maxp.offset + 4)
  const off = (g: number) =>
    longLoca ? dv.getUint32(loca.offset + g * 4) : dv.getUint16(loca.offset + g * 2) * 2
  const codes = new Set<number>()
  for (const ch of text) codes.add(ch.codePointAt(0) as number)
  const keep = new Set<number>([0])
  const queue = [...glyphIds(font, codes).values()]
  while (queue.length > 0) {
    const g = queue.pop() as number
    if (keep.has(g) || g >= nGlyphs) continue
    keep.add(g)
    const s = off(g)
    const e = off(g + 1)
    if (e - s < 10 || dv.getInt16(glyf.offset + s) >= 0) continue
    // Composite glyph: queue its components.
    let at = glyf.offset + s + 10
    for (;;) {
      const flags = dv.getUint16(at)
      queue.push(dv.getUint16(at + 2))
      at += 4 + (flags & 1 ? 4 : 2)
      if (flags & 8) at += 2
      else if (flags & 0x40) at += 4
      else if (flags & 0x80) at += 8
      if (!(flags & 0x20)) break
    }
  }
  // New glyf (4-byte aligned glyphs) and a long loca.
  let size = 0
  for (const g of keep) size += (off(g + 1) - off(g) + 3) & ~3
  const newGlyf = new Uint8Array(size)
  const newLoca = new Uint8Array((nGlyphs + 1) * 4)
  const lv = new DataView(newLoca.buffer)
  let o = 0
  for (let g = 0; g < nGlyphs; g++) {
    lv.setUint32(g * 4, o)
    if (!keep.has(g)) continue
    const s = off(g)
    const e = off(g + 1)
    newGlyf.set(font.subarray(glyf.offset + s, glyf.offset + e), o)
    o += (e - s + 3) & ~3
  }
  lv.setUint32(nGlyphs * 4, o)
  const newHead = font.slice(head.offset, head.offset + head.length)
  const hv = new DataView(newHead.buffer)
  hv.setUint32(8, 0) // checkSumAdjustment, set below
  hv.setInt16(50, 1)
  const post = t.get('post')
  // post version 3: no glyph names.
  const newPost = post ? font.slice(post.offset, post.offset + Math.min(32, post.length)) : null
  if (newPost && newPost.length === 32) new DataView(newPost.buffer).setUint32(0, 0x00030000)
  const data = new Map<string, Uint8Array>()
  for (const tag of [...KEEP, ...KEEP_REST]) {
    const tb = t.get(tag)
    if (!tb) continue
    if (tag === 'glyf') data.set(tag, newGlyf)
    else if (tag === 'loca') data.set(tag, newLoca)
    else if (tag === 'head') data.set(tag, newHead)
    else if (tag === 'post' && newPost) data.set(tag, newPost)
    else data.set(tag, font.subarray(tb.offset, tb.offset + tb.length))
  }
  const tags = [...data.keys()].sort()
  const n = tags.length
  let total = 12 + n * 16
  for (const tag of tags) total += ((data.get(tag) as Uint8Array).length + 3) & ~3
  const out = new Uint8Array(total)
  const ov = new DataView(out.buffer)
  ov.setUint32(0, 0x00010000)
  const pow = 2 ** Math.floor(Math.log2(n))
  ov.setUint16(4, n)
  ov.setUint16(6, pow * 16)
  ov.setUint16(8, Math.log2(pow))
  ov.setUint16(10, n * 16 - pow * 16)
  let at = 12 + n * 16
  let headAt = 0
  tags.forEach((tag, i) => {
    const b = data.get(tag) as Uint8Array
    const rec = 12 + i * 16
    for (let k = 0; k < 4; k++) out[rec + k] = tag.charCodeAt(k)
    ov.setUint32(rec + 4, checksum(b))
    ov.setUint32(rec + 8, at)
    ov.setUint32(rec + 12, b.length)
    out.set(b, at)
    if (tag === 'head') headAt = at
    at += (b.length + 3) & ~3
  })
  ov.setUint32(headAt + 8, (0xb1b0afba - checksum(out)) >>> 0)
  return out
}

// ---------- applying the fonts to a page ----------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** Characters drawn by the `<text>` elements of an SVG string. */
export function svgText(svg: string): string {
  let s = ''
  for (const m of svg.matchAll(/>([^<]+)</g)) s += m[1]
  return s.replace(/&(\w+);/g, (_, e: string) => ENTITIES[e] ?? '')
}

/** Font kinds used by an SVG's font-family attributes, and whether any text is bold. */
export function svgFonts(svg: string): { kinds: FontKind[]; bold: boolean } {
  const kinds = new Set<FontKind>()
  for (const m of svg.matchAll(/font-family="([^"]*)"/g)) kinds.add(fontKind(m[1] as string))
  return { kinds: [...kinds], bold: /font-weight="bold"/.test(svg) }
}

/** Puts the embedded family first in every font-family attribute (the original list stays as fallback). */
export function withEmbeddedFamilies(svg: string, only = false): string {
  return svg.replace(/font-family="([^"]*)"/g, (_, f: string) => {
    const e = EMBED_FAMILY[fontKind(f)]
    return `font-family="${only ? e : `${e}, ${f}`}"`
  })
}

const base64 = (b: Uint8Array): string => btoa(binaryString(b))

/**
 * The SVG with its fonts embedded: an @font-face per used font (subset to the page's characters)
 * and font-family lists that name it first. Text stays text. Pages whose fonts cannot be loaded
 * come back unchanged.
 */
export async function embedSvgFonts(svg: string): Promise<string> {
  const { kinds, bold } = svgFonts(svg)
  if (kinds.length === 0) return svg
  const chars = svgText(svg)
  const faces: string[] = []
  try {
    for (const kind of kinds) {
      for (const b of bold ? [false, true] : [false]) {
        const sub = subsetTtf(await loadFont(kind, b), chars)
        faces.push(
          `@font-face{font-family:${EMBED_FAMILY[kind]};font-weight:${b ? 'bold' : 'normal'};src:url(data:font/ttf;base64,${base64(sub)}) format("truetype")}`,
        )
      }
    }
  } catch {
    return svg
  }
  const body = withEmbeddedFamilies(svg)
  const open = /^<svg[^>]*>/.exec(body)
  if (!open) return svg
  return `${open[0]}<defs><style>${faces.join('')}</style></defs>${body.slice(open[0].length)}`
}

/** Binary string of bytes (what jsPDF's virtual file system takes). */
export function binaryString(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000)
    s += String.fromCharCode(...b.subarray(i, Math.min(b.length, i + 0x8000)))
  return s
}
