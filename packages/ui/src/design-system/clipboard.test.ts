import { afterEach, describe, expect, it, vi } from 'vitest'
import { clipboardFallbackText, copyImageOrSave, copyTextOrSave } from './clipboard'
import { transformTag } from './transformTag'

afterEach(() => vi.unstubAllGlobals())

describe('clipboard fallback', () => {
  it('saves a file and says so plainly when the write is refused', async () => {
    const denied = new DOMException('Write permission denied.', 'NotAllowedError')
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(denied) } })
    const save = vi.fn()
    const notify = vi.fn()
    const ok = await copyTextOrSave('a\tb', { fileName: 'table.tsv', save, notify })
    expect(ok).toBe(false)
    expect(save).toHaveBeenCalledWith('table.tsv', expect.any(Blob))
    expect(notify).toHaveBeenCalledWith(clipboardFallbackText('table.tsv'))
    expect(notify.mock.calls[0]?.[0]).not.toMatch(/Failed to execute|DOMException|permission/i)
  })
  it('does not save when the text reached the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const save = vi.fn()
    expect(await copyTextOrSave('x', { fileName: 'x.txt', save })).toBe(true)
    expect(writeText).toHaveBeenCalledWith('x')
    expect(save).not.toHaveBeenCalled()
  })
  it('falls back for images when the API is missing', async () => {
    vi.stubGlobal('navigator', {})
    const save = vi.fn()
    const notify = vi.fn()
    const blob = new Blob(['p'], { type: 'image/png' })
    expect(await copyImageOrSave(blob, { fileName: 'page.png', save, notify })).toBe(false)
    expect(save).toHaveBeenCalledWith('page.png', blob)
    expect(notify).toHaveBeenCalledWith('Clipboard not available here; saved page.png instead')
  })
})

describe('transform tag', () => {
  it('names the scale briefly', () => {
    expect(transformTag({ type: 'linear' })).toBe('Lin')
    expect(transformTag({ type: 'log' })).toBe('Log')
    expect(transformTag({ type: 'logicle' })).toBe('Logicle')
    expect(transformTag({ type: 'weird' })).toBe('weird')
  })
})
