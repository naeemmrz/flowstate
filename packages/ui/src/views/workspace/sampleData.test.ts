import { describe, expect, it } from 'vitest'
import { useRuntime } from '../../runtime'
import { loadSampleSet } from './sampleData'

describe('sample data', () => {
  it('says how far the download is in the status bar, then clears it', async () => {
    const seen: string[] = []
    const off = useRuntime.subscribe((s) => {
      if (s.loading) seen.push(`${s.loading.name} ${s.loading.index}/${s.loading.total}`)
    })
    const get = async () => new Response(new Uint8Array([1, 2, 3]))
    const set = await loadSampleSet('/', get, true)
    off()
    expect(set.loose).toHaveLength(3)
    expect(seen[0]).toBe('sample data 1/3')
    expect(seen.at(-1)).toBe('sample data 3/3')
    expect(useRuntime.getState().loading).toBeNull()
  })
})
