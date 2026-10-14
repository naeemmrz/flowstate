import type { ParamInfo } from '@flowstate/schemas'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, preferredTransforms, useSettings } from './settings'

const param = (name: string, kind: ParamInfo['kind']): ParamInfo =>
  ({ name, kind, range: 262144 }) as ParamInfo

describe('settings', () => {
  afterEach(() => useSettings.getState().reset())

  it('starts from the defaults (1M events, circles, logicle)', () => {
    const s = useSettings.getState()
    expect(s.maxEvents).toBe(1_000_000)
    expect(s.pointShape).toBe('circle')
    expect(s.fluorTransform).toBe('logicle')
  })

  it('stores no per-sample transforms when the preferences match the built-in defaults', () => {
    expect(preferredTransforms([param('FSC-A', 'scatter'), param('CD3', 'fluor')])).toEqual({})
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
