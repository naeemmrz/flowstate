export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const SUP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
}

/**
 * Axis labels use unicode superscripts (10⁴). Standard PDF fonts lack most of them, so they are
 * emitted as raised, smaller tspans, which render the same in SVG, PNG and PDF.
 */
export function labelTspans(label: string, fontSize: number): string {
  let out = ''
  let run = ''
  const flush = () => {
    if (run) out += esc(run)
    run = ''
  }
  let sup = ''
  const flushSup = () => {
    if (sup) {
      out += `<tspan dy="${(-fontSize * 0.38).toFixed(2)}" font-size="${(fontSize * 0.7).toFixed(2)}">${esc(sup)}</tspan>`
      sup = ''
    }
  }
  for (const ch of label) {
    const s = SUP[ch]
    if (s !== undefined) {
      flush()
      sup += s
    } else {
      flushSup()
      run += ch
    }
  }
  flush()
  flushSup()
  return out
}

/** Superscript characters the embedded (Liberation) fonts have: ¹ to ⁹, not ⁰ or ⁻. */
const EMBEDDED_SUP: Record<string, string> = {
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
}

/**
 * For PDFs drawn with the embedded fonts: raised superscript tspans become Unicode superscripts,
 * so a tick label is one text run ("10²") that copies and searches without a space. Exponents
 * with a digit the fonts lack (⁰, ⁻) stay raised tspans.
 */
export function unicodeSuperscripts(svg: string): string {
  return svg.replace(
    /<tspan dy="-[\d.]+" font-size="[\d.]+">([0-9-]+)<\/tspan>/g,
    (all, d: string) =>
      [...d].every((c) => EMBEDDED_SUP[c]) ? [...d].map((c) => EMBEDDED_SUP[c]).join('') : all,
  )
}

/**
 * Text for the clipboard and files: no whitespace (spaces, no-break spaces, zero-width marks)
 * between a number and its superscript exponent, so "10 ³" or "10\u00a0³" copies as "10³".
 */
export function tightSuperscripts(s: string): string {
  return s.replace(
    /([0-9A-Za-z)\]⁰¹²³⁴⁵⁶⁷⁸⁹⁻])[\s\u00a0\u200b\u2009\u202f]+(?=[⁰¹²³⁴⁵⁶⁷⁸⁹⁻])/g,
    '$1',
  )
}

/** Superscript digits and minus to caret form for ASCII-only text: "10³" becomes "10^3". */
export function asciiSuperscripts(s: string): string {
  return s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, (run) => `^${[...run].map((c) => SUP[c] ?? c).join('')}`)
}

/** Round to two decimals and drop trailing zeros so SVG stays compact and snapshot-stable. */
export const n2 = (v: number): string => {
  const r = Math.round(v * 100) / 100
  return Object.is(r, -0) ? '0' : String(r)
}
