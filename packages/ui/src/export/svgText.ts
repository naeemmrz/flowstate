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

/** Round to two decimals and drop trailing zeros so SVG stays compact and snapshot-stable. */
export const n2 = (v: number): string => {
  const r = Math.round(v * 100) / 100
  return Object.is(r, -0) ? '0' : String(r)
}
