import type { Engine } from '@flowstate/engine'
import { gateColor } from '@flowstate/plot-engine'
import type { Dim, Gate } from '@flowstate/schemas'
import { descendants, type GateDoc } from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { backgateAtom } from './atoms'
import { chainGates } from './lib'

export interface BackgatePoints {
  /** x, y pairs in scale units, as the engine returns them. */
  points: Float32Array
  color: string
  name: string
}

/** Most events a backgate overlay draws (it sits on top of the plot's own events). */
const CAP = 60_000

/**
 * The events of the backgate population on the axes of this plot, when the plot shows a population
 * it came from (or all events). Null when backgating is off, the plot is not an ancestor, or the
 * events are not in yet.
 */
export function useBackgate(a: {
  engine: Engine
  engineId: string | undefined
  compVersion: number
  engineGates: Gate[]
  gates: Record<string, GateDoc>
  gateOrder: readonly string[]
  /** Population this plot shows (null: all events). */
  pop: string | null
  x: Dim
  y: Dim | null
}): BackgatePoints | null {
  const target = useAtomValue(backgateAtom)
  const gate = target ? a.gates[target] : undefined
  const ancestor =
    !!gate &&
    target !== a.pop &&
    (a.pop === null || descendants(a.gates, a.pop).includes(target as string))
  const on = !!gate && ancestor && !!a.y && !!a.engineId
  const [out, setOut] = useState<{ key: string; value: BackgatePoints } | null>(null)
  const ref = useRef(a)
  ref.current = a
  const chain = on && target ? chainGates(a.engineGates, target) : []
  const key = on
    ? JSON.stringify([a.engineId, a.compVersion, target, a.x, a.y, chain, gate?.color ?? ''])
    : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes every input
  useEffect(() => {
    if (!on || !target) return
    const r = ref.current
    let live = true
    const t = setTimeout(() => {
      void r.engine
        .points({
          sample: r.engineId as string,
          x: r.x,
          y: r.y as Dim,
          gates: chainGates(r.engineGates, target),
          population: target,
          max_points: CAP,
          seed: 42,
        })
        .then((res) => {
          if (!live) return
          const g = r.gates[target]
          const color = g?.color ?? gateColor(Math.max(0, r.gateOrder.indexOf(target)))
          setOut({ key, value: { points: res.data, color, name: g?.name ?? '' } })
        })
        .catch(() => undefined)
    }, 40)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [key])
  return on && out?.key === key ? out.value : null
}
