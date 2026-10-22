/** Build a small FCS 3.1 file in memory (float32, list mode) for specs that need odd data. */
export interface FcsColumn {
  name: string
  values: ArrayLike<number>
  range?: number
}

export function buildFcs(
  columns: FcsColumn[],
  fileName = 'synthetic.fcs',
  extra: Record<string, string> = {},
): Buffer {
  const n = columns[0]?.values.length ?? 0
  const kw: Record<string, string> = {
    $BYTEORD: '1,2,3,4',
    $DATATYPE: 'F',
    $MODE: 'L',
    $NEXTDATA: '0',
    $PAR: String(columns.length),
    $TOT: String(n),
    $FIL: fileName,
    ...extra,
  }
  columns.forEach((c, i) => {
    const k = i + 1
    kw[`$P${k}N`] = c.name
    kw[`$P${k}S`] = c.name
    kw[`$P${k}B`] = '32'
    kw[`$P${k}E`] = '0,0'
    kw[`$P${k}R`] = String(c.range ?? 262144)
  })
  const data = Buffer.alloc(n * columns.length * 4)
  for (let r = 0; r < n; r++)
    for (const [i, c] of columns.entries())
      data.writeFloatLE(c.values[r] ?? 0, (r * columns.length + i) * 4)
  const text = (b: number, e: number) =>
    `/${Object.entries({ ...kw, $BEGINDATA: String(b), $ENDDATA: String(e) })
      .map(([k, v]) => `${k}/${v}`)
      .join('/')}/`
  let begin = 512
  let t = text(begin, begin + data.length - 1)
  for (let i = 0; i < 3; i++) {
    begin = Math.max(512, 58 + Buffer.byteLength(t))
    t = text(begin, begin + data.length - 1)
  }
  const pad = (v: number) => String(v).padStart(8, ' ')
  const header = `FCS3.1    ${pad(58)}${pad(57 + Buffer.byteLength(t))}${pad(begin)}${pad(begin + data.length - 1)}${pad(0)}${pad(0)}`
  const out = Buffer.alloc(begin + data.length)
  out.write(header, 0, 'latin1')
  out.write(t, 58, 'latin1')
  data.copy(out, begin)
  return out
}

/** Deterministic pseudo-random normal-ish values. */
export function noise(n: number, mean: number, sd: number, seed = 1): number[] {
  let s = seed
  const rnd = () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
  return Array.from({ length: n }, () => mean + sd * (rnd() + rnd() + rnd() + rnd() - 2) * 1.7)
}
