import type { ParamInfo } from '@flowstate/schemas'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, preferredTransforms, useSettings } from './settings'

const param = (name: string, kind: ParamInfo['kind']): ParamInfo =>
  ({ name, kind, range: 262144 }) as ParamInfo

describe('settings', () => {
  afterEach(() => useSettings.getState().reset())

  it('starts from the defaults (1M events, circles, log fluorescence)', () => {
    const s = useSettings.getState()
    expect(s.maxEvents).toBe(1_000_000)
    expect(s.pointShape).toBe('circle')
    expect(s.fluorTransform).toBe('log')
  })

  it('stores a log transform for fluorescence and nothing for linear scatter by default', () => {
    expect(preferredTransforms([param('FSC-A', 'scatter'), param('CD3', 'fluor')])).toEqual({
      CD3: { type: 'log', decades: 4.5, top: 262144 },
    })
  })

  it('stores no per-sample transforms when the preferences match the built-in defaults', () => {
    useSettings.getState().set({ fluorTransform: 'logicle' })
    expect(preferredTransforms([param('FSC-A', 'scatter'), param('CD3', 'fluor')])).toEqual({})
  })

  it('moves settings saved with the old logicle default to log', async () => {
    const opts = useSettings.persist.getOptions()
    const out = (await opts.migrate?.({ fluorTransform: 'logicle', maxEvents: 5000 }, 1)) as {
      fluorTransform: string
      maxEvents: number
    }
    expect(out.fluorTransform).toBe('log')
    expect(out.maxEvents).toBe(5000)
  })

  it('applies preferred scales to newly imported parameters only by kind', () => {
    useSettings.getState().set({ fluorTransform: 'asinh', scatterTransform: 'log' })
    const t = preferredTransforms([
      param('FSC-A', 'scatter'),
      param('CD3', 'fluor'),
      param('Time', 'time'),
    ])
    expect(t['CD3']).toEqual({ type: 'asinh', cofactor: 150 })
    expect(t['FSC-A']?.type).toBe('log')
    expect(t['Time']).toBeUndefined()
  })

  it('reset restores every default', () => {
    useSettings.getState().set({ maxEvents: 5000, confirmDelete: true })
    useSettings.getState().reset()
    const { set: _s, reset: _r, ...rest } = useSettings.getState()
    expect(rest).toEqual(DEFAULT_SETTINGS)
  })
})
