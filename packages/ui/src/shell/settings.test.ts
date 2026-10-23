import type { ParamInfo } from '@flowstate/schemas'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, preferredTransforms, useSettings } from './settings'

const param = (name: string, kind: ParamInfo['kind']): ParamInfo =>
  ({ name, kind, range: 262144 }) as ParamInfo

describe('settings', () => {
  afterEach(() => useSettings.getState().reset())

  it('moves a saved Legacy rainbow density map to FlowState', async () => {
    const opts = useSettings.persist.getOptions()
    const out = (await opts.migrate?.({ colorMap: 'rainbow', maxEvents: 5000 }, 3)) as {
      colorMap: string
      maxEvents: number
    }
    expect(out.colorMap).toBe('flowstate')
    expect(out.maxEvents).toBe(5000)
    const kept = (await opts.migrate?.({ colorMap: 'inferno' }, 3)) as { colorMap: string }
    expect(kept.colorMap).toBe('inferno')
  })

  it('starts from the defaults (1M events, circles, logicle fluorescence)', () => {
    const s = useSettings.getState()
    expect(s.maxEvents).toBe(1_000_000)
    expect(s.pointShape).toBe('circle')
    expect(s.fluorTransform).toBe('logicle')
  })

  it('stores no per-sample transforms by default (logicle fluorescence, linear scatter)', () => {
    expect(preferredTransforms([param('FSC-A', 'scatter'), param('CD3', 'fluor')])).toEqual({})
  })

  it('stores a log transform for fluorescence when log is preferred', () => {
    useSettings.getState().set({ fluorTransform: 'log' })
    expect(preferredTransforms([param('FSC-A', 'scatter'), param('CD3', 'fluor')])).toEqual({
      CD3: { type: 'log', decades: 4.5, top: 262144 },
    })
  })

  it('moves settings saved under the v2 log default back to logicle, keeping the rest', async () => {
    const opts = useSettings.persist.getOptions()
    const out = (await opts.migrate?.({ fluorTransform: 'log', maxEvents: 5000 }, 2)) as {
      fluorTransform: string
      maxEvents: number
    }
    expect(out.fluorTransform).toBe('logicle')
    expect(out.maxEvents).toBe(5000)
    const v1 = (await opts.migrate?.({ fluorTransform: 'logicle' }, 1)) as {
      fluorTransform: string
    }
    expect(v1.fluorTransform).toBe('logicle')
    const biex = (await opts.migrate?.({ fluorTransform: 'biex' }, 2)) as { fluorTransform: string }
    expect(biex.fluorTransform).toBe('biex')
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
