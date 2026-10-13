import { describe, expect, it } from 'vitest'
import { detectBackend } from './index'

describe('plot-engine', () => {
  it('falls back to canvas2d in node', async () => {
    expect(await detectBackend()).toBe('canvas2d')
  })
})
