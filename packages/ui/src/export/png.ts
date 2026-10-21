/** PNG metadata: physical resolution (pHYs), so print layouts open at the size they were made for. */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const SIG = [137, 80, 78, 71, 13, 10, 26, 10]
const isPng = (b: Uint8Array) => b.length > 33 && SIG.every((v, i) => b[i] === v)

/**
 * The PNG with a pHYs chunk saying `dpi` pixels per inch (any existing pHYs is replaced). Bytes
 * that are not a PNG come back unchanged.
 */
export function withPngDpi(png: Uint8Array, dpi: number): Uint8Array {
  if (!isPng(png)) return png
  const ppm = Math.round(dpi / 0.0254)
  const chunk = new Uint8Array(21)
  const v = new DataView(chunk.buffer)
  v.setUint32(0, 9)
  chunk.set([0x70, 0x48, 0x59, 0x73], 4) // "pHYs"
  v.setUint32(8, ppm)
  v.setUint32(12, ppm)
  chunk[16] = 1 // unit: metre
  v.setUint32(17, crc32(chunk.subarray(4, 17)))
  // Copy chunk by chunk, dropping any old pHYs and inserting ours right after IHDR.
  const parts: Uint8Array[] = [png.subarray(0, 8)]
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let at = 8
  while (at + 12 <= png.length) {
    const len = dv.getUint32(at)
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    const end = at + 12 + len
    if (end > png.length) break
    if (type !== 'pHYs') parts.push(png.subarray(at, end))
    if (type === 'IHDR') parts.push(chunk)
    at = end
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/** Pixels per inch stored in a PNG's pHYs chunk, or null. */
export function pngDpi(png: Uint8Array): number | null {
  if (!isPng(png)) return null
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let at = 8
  while (at + 12 <= png.length) {
    const len = dv.getUint32(at)
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if (type === 'pHYs' && png[at + 16] === 1) return Math.round(dv.getUint32(at + 8) * 0.0254)
    at += 12 + len
  }
  return null
}

export const PNG_DPIS = [150, 300, 600] as const
export type PngDpi = (typeof PNG_DPIS)[number]
