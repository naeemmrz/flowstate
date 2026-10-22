/**
 * The one file-name sanitiser for every export (CSV, PNG, SVG, PDF, FCS, presets, bundles): unsafe
 * characters become "_", runs collapse, edges are trimmed; unicode letters and single spaces stay.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
const UNSAFE = /[\u0000-\u001f\u007f\\/:*?"<>|%]+/g
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i

export function safeFileName(s: string, fallback = 'export'): string {
  const out = s
    .normalize('NFC')
    .replace(UNSAFE, '_')
    .replace(/\s+/g, ' ')
    .replace(/_+/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '')
    .slice(0, 120)
    .replace(/^[\s._]+|[\s._]+$/g, '')
  return !out || RESERVED.test(out) ? fallback : out
}

/** A full file name: safe stem plus the extension (given with or without the dot). */
export function safeFile(stem: string, ext: string, fallback = 'export'): string {
  return `${safeFileName(stem, fallback)}.${ext.replace(/^\./, '')}`
}

/** Make a whole `name.ext` safe, keeping the last extension. */
export function safeFullName(name: string): string {
  const m = /^(.*)\.([A-Za-z0-9]{1,12})$/.exec(name)
  return m ? safeFile(m[1] ?? '', m[2] ?? '') : safeFileName(name)
}
