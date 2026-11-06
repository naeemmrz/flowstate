import type { Engine } from '@flowstate/engine'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setRuntimeEngine, useRuntime } from './runtime'
import { resetSteps } from './steps'
import { setSteps, useSteps } from './stepsStore'

/** Engine stub whose crash notification the test fires. */
function crashable() {
  let fire: () => void = () => undefined
  const engine = {
    kind: 'wasm',
    onRestart: (cb: () => void) => {
      fire = cb
      return () => undefined
    },
  } as unknown as Engine
  return { engine, crash: () => fire() }
}

afterEach(() => {
  setRuntimeEngine(null)
  setSteps({ status: {}, results: {}, errors: {}, progress: {}, restarted: {} })
})

describe('engine restart after a trap', () => {
  it('forgets the loaded samples so they reload, and bumps the restart count', () => {
    vi.useFakeTimers()
    const { engine, crash } = crashable()
    setRuntimeEngine(engine)
    useRuntime.setState({ engineIds: { a: 'e1' }, status: { a: 'ready' } })
    const before = useRuntime.getState().restarts
    crash()
    vi.runAllTimers()
    const s = useRuntime.getState()
    expect(s.engine).toBe(engine)
    expect(s.engineIds).toEqual({})
    expect(s.status).toEqual({})
    expect(s.restarts).toBe(before + 1)
    vi.useRealTimers()
  })
  it('ignores a crash of an engine that was replaced', () => {
    vi.useFakeTimers()
    const first = crashable()
    setRuntimeEngine(first.engine)
    const second = crashable()
    setRuntimeEngine(second.engine)
    useRuntime.setState({ engineIds: { a: 'e1' } })
    first.crash()
    vi.runAllTimers()
    expect(useRuntime.getState().engineIds).toEqual({ a: 'e1' })
    vi.useRealTimers()
  })
  it('keeps the failed run and its message, drops the rest', () => {
    setSteps({
      status: { bad: 'error', ok: 'ready' },
      errors: { bad: 'The engine ran out of memory for this run: use fewer events or parameters.' },
    })
    resetSteps(true)
    const s = useSteps.getState()
    expect(s.status).toEqual({ bad: 'error' })
    expect(s.errors.bad).toMatch(/ran out of memory/)
    resetSteps(false)
    expect(useSteps.getState().status).toEqual({})
  })
})
