import type { Engine } from '@flowstate/engine'
import { describe, expect, it } from 'vitest'
import { colourRange, concatClouds, dataRange, edgePiles, finiteGate, loadCloud } from './points'

const lin = { type: 'linear' } as const

describe('point clouds', () => {
  it('builds a finite-only gate over the plotted dims', () => {
    const g = finiteGate([
      { param: 'a', transform: lin },
      { param: 'b', transform: lin },
    ])
    expect(g.shape.kind).toBe('rect')
    expect(g.dims).toHaveLength(2)
    expect(finiteGate([{ param: 'a', transform: lin }]).shape.kind).toBe('range')
  })

  it('concatenates per-sample points with sample indices and aligned colour', () => {
    const c = concatClouds(
      [
        { xy: new Float32Array([1, 2, 3, 4]), c: new Float32Array([7, 8]), n: 2 },
        { xy: new Float32Array([5, 6]), c: new Float32Array([9]), n: 1 },
      ],
      10,
    )
    expect(Array.from(c.x)).toEqual([1, 3, 5])
    expect(Array.from(c.y)).toEqual([2, 4, 6])
    expect(Array.from(c.sample)).toEqual([0, 0, 1])
    expect(Array.from(c.c ?? [])).toEqual([7, 8, 9])
    expect(c.total).toBe(10)
  })

  it('requests x/y and colour with identical gates, population and seed', async () => {
    const calls: Record<string, unknown>[] = []
    const engine = {
      points: async (req: Record<string, unknown>) => {
        calls.push(req)
        return { n: 1, total: 5, data: new Float32Array([1, 2]) }
      },
    } as unknown as Engine
    const cloud = await loadCloud(
      engine,
      [{ eid: 's1' }, { eid: 's2' }],
      { param: 'u1', transform: lin },
      { param: 'u2', transform: lin },
      { param: 'CD3', transform: lin },
      1000,
      9,
    )
    expect(calls).toHaveLength(4)
    for (let i = 0; i < calls.length; i += 2) {
      const a = calls[i] as Record<string, unknown>
      const b = calls[i + 1] as Record<string, unknown>
      expect(a.gates).toEqual(b.gates)
      expect(a.population).toBe(b.population)
      expect(a.seed).toBe(b.seed)
      expect(a.max_points).toBe(500)
    }
    expect(cloud.x.length).toBe(2)
    expect(cloud.total).toBe(10)
  })

  it('ranges ignore NaN and tolerate constant data', () => {
    const [lo, hi] = dataRange(new Float32Array([Number.NaN, 0, 10, 5]))
    expect(lo).toBeLessThan(0)
    expect(hi).toBeGreaterThan(10)
    const [a, b] = dataRange(new Float32Array([3, 3, 3]))
    expect(b).toBeGreaterThan(a)
    expect(dataRange(new Float32Array([]))).toEqual([0, 1])
    expect(colourRange(new Float32Array([1, 2, 3, 4, 100]))[0]).toBe(1)
  })

  it('finds points piled on a clamping axis edge and fits the range without them', () => {
    const x = Float32Array.from([0, 0, 1, 2, 3])
    const y = Float32Array.from([5, 6, 0, 7, 8])
    const { piled, piles } = edgePiles(x, y, [0, null], [0, null])
    expect(piles).toEqual({ left: 2, right: 0, bottom: 1, top: 0 })
    expect([...piled]).toEqual([1, 1, 1, 0, 0])
    const [lo, hi] = dataRange(x, 0, piled)
    expect([lo, hi]).toEqual([2, 3])
    // all piled: fall back to every point
    expect(dataRange(x, 0, new Uint8Array(5).fill(1))).toEqual([0, 3])
  })
})
