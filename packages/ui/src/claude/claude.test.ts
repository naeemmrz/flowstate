// @ts-expect-error node types are not part of the ui package
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pack, unpack } from './frame'
import { peaksAndDips } from './geometry'
import { hmac, normalCode, proof } from './hmac'
import { addCommand, isWholeCode } from './setup'
import { HANDLERS } from './tools'

describe('Claude Code link', () => {
  it('computes HMAC-SHA-256 (RFC 4231 and long inputs)', () => {
    expect(hmac('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    )
    expect(hmac('key', 'The quick brown fox jumps over the lazy dog')).toBe(
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    )
  })

  it('matches the crypto of the platform for every padding length', async () => {
    const enc = new TextEncoder()
    const secret = 'K'.repeat(70)
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    for (let n = 0; n < 130; n++) {
      const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('x'.repeat(n))))
      const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('')
      expect(hmac(secret, 'x'.repeat(n))).toBe(hex)
    }
  })

  it('reads a code however it is typed', () => {
    expect(normalCode(' abcdef-ghjkmn ')).toBe('ABCDEFGHJKMN')
    expect(isWholeCode('ABCDEF-GHJKMN-PQRSTU-VWXYZ2')).toBe(true)
    expect(isWholeCode('ABCDEF')).toBe(false)
    expect(proof('ab-c', 'bridge', 1, 'x', 'y')).toBe(proof('ABC', 'bridge', 1, 'x', 'y'))
    expect(proof('abc', 'window', 1, 'x', 'y')).not.toBe(proof('abc', 'bridge', 1, 'x', 'y'))
  })

  it('packs bytes behind their message', () => {
    const u = unpack(pack({ t: 'file', name: 'µ' }, new Uint8Array([1, 2, 3])).buffer)
    expect(u.json).toEqual({ t: 'file', name: 'µ' })
    expect([...u.data]).toEqual([1, 2, 3])
  })

  it('quotes the path of the app', () => {
    expect(addCommand('C:\\Program Files\\FlowState\\flowstate.exe')).toBe(
      'claude mcp add --scope user flowstate -- "C:\\Program Files\\FlowState\\flowstate.exe" --mcp',
    )
  })

  it('has a handler for every tool the bridge offers, and no others', () => {
    const path = new URL('../../../../crates/mcp/tools.json', import.meta.url)
    const tools = JSON.parse(readFileSync(path, 'utf8')) as {
      name: string
      annotations: { readOnlyHint?: boolean }
    }[]
    // the bridge answers list_projects itself
    const names = tools.map((t) => t.name).filter((n) => n !== 'list_projects')
    expect(Object.keys(HANDLERS).sort()).toEqual(names.sort())
    // a tool said to be read-only never needs edit access
    for (const t of tools)
      if (t.annotations.readOnlyHint) expect(HANDLERS[t.name]?.edits ?? false).toBe(false)
  })
})

describe('peaksAndDips', () => {
  const bell = (n: number, at: number, w: number, h: number) =>
    Array.from({ length: n }, (_, i) => h * Math.exp(-((i - at) ** 2) / (2 * w * w)))
  it('finds two peaks and the dip between them', () => {
    const a = bell(64, 15, 4, 100)
    const b = bell(64, 45, 5, 40)
    const r = peaksAndDips(a.map((v, i) => v + (b[i] as number)))
    expect(r.peaks).toEqual([15, 45])
    expect(r.dips).toHaveLength(1)
    expect(r.dips[0]).toBeGreaterThan(24)
    expect(r.dips[0]).toBeLessThan(35)
  })
  it('does not split one peak with a noisy top, and takes an empty histogram', () => {
    const noisy = bell(64, 30, 8, 100).map((v, i) => v * (1 + (i % 2 ? 0.05 : -0.05)))
    expect(peaksAndDips(noisy).peaks).toHaveLength(1)
    expect(peaksAndDips(new Array(64).fill(0))).toEqual({ peaks: [], dips: [] })
  })
})
