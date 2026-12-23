/** Messages with bytes: u32le length of the JSON, the JSON, the bytes (see `hub.rs` in crates/mcp). */
export function pack(v: unknown, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(v))
  const out = new Uint8Array(4 + json.length + data.length)
  new DataView(out.buffer).setUint32(0, json.length, true)
  out.set(json, 4)
  out.set(data, 4 + json.length)
  return out
}

export function unpack(buf: ArrayBuffer): { json: unknown; data: Uint8Array<ArrayBuffer> } {
  const n = new DataView(buf).getUint32(0, true)
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)))
  return { json, data: new Uint8Array(buf, 4 + n) }
}
