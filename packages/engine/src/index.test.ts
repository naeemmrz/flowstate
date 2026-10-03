import { describe, expect, it } from 'vitest'
import { detectCapabilities, FakeEngine } from './index'

describe('engine', () => {
  it('fake engine answers', async () => {
    const e = new FakeEngine()
    expect(await e.hello('x')).toContain('Hello, x')
    expect((await e.summarizeFcs(new Uint8Array(3))).n_events).toBe(3)
  })
  it('capabilities never throw outside a browser', () => {
    expect(detectCapabilities().hardwareConcurrency).toBeGreaterThan(0)
  })
})
