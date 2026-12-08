import { useEffect, useState } from 'react'
import { memoryEstimate, useRuntime } from '../runtime'
import { inTabFrame } from '../tabs/frame'
import { useEngine } from './EngineProvider'
import {
  fmtGB,
  fromNative,
  type NativeResources,
  type Pressure,
  pressure,
  type ResourceReading,
  tabsTotal,
} from './resources'

type Reading = ResourceReading & {
  systemCpu?: number
  freeBytes?: number
  level?: Pressure
  /** Part of the estimate that is the working memory of analysis runs going now. */
  runBytes?: number
  /** The analysis engine's own memory while a run goes. */
  workerBytes?: number
  samples?: number
  /** Samples counted that are still being read into the engine. */
  loading?: number
  /** All of FlowState's tabs in this window, when there are several. */
  tabs?: { n: number; bytes: number } | null
}

/** What each tab of a window publishes for its siblings (same-origin frames of the tab host). */
type MemoryWindow = Window & { flowstateMemory?: number }

/** The estimate of every FlowState tab in this window (this one included), or null outside tabs. */
function windowTabs(own: number): { n: number; bytes: number } | null {
  if (!inTabFrame()) return null
  const all: number[] = []
  try {
    const frames = window.parent.frames
    for (let i = 0; i < frames.length; i++) {
      const w = frames[i] as MemoryWindow | undefined
      const v = w === window ? own : w?.flowstateMemory
      if (typeof v === 'number') all.push(v)
    }
  } catch {
    return null
  }
  return all.length > 1 ? tabsTotal(all) : null
}

/**
 * Status-bar readout of memory and processor use. The desktop app measures its own process and the
 * computer; a browser cannot see either, so it shows an estimate of the memory the samples take in
 * the browser engine against that engine's budget (the same figure the import question and the
 * analysis memory check use), and whether work is running.
 */
export function ResourceMeter() {
  const engine = useEngine()
  const [r, setR] = useState<Reading | null>(null)
  const working = useRuntime(
    (s) => s.loading !== null || s.importing > 0 || Object.keys(s.runBytes).length > 0,
  )
  // a sample loaded, queued, removed or a run started: read again at once, not at the next tick
  const changed = useRuntime((s) => s.engineIds)
  const changedStatus = useRuntime((s) => s.status)
  const changedRuns = useRuntime((s) => s.runBytes)
  const changedImports = useRuntime((s) => s.importFiles)
  const native = engine?.kind === 'tauri'
  // biome-ignore lint/correctness/useExhaustiveDependencies: the runtime fields are re-read triggers
  useEffect(() => {
    let live = true
    const tick = async () => {
      if (native) {
        try {
          const { invoke } = await import('@tauri-apps/api/core')
          const n = await invoke<NativeResources>('resource_usage')
          if (live) setR(fromNative(n))
        } catch {
          if (live) setR(null)
        }
      } else {
        const m = memoryEstimate()
        ;(window as MemoryWindow).flowstateMemory = m.bytes
        if (live)
          setR({
            usedBytes: m.bytes,
            limitBytes: m.budget,
            cpu: null,
            measured: false,
            runBytes: m.runs,
            workerBytes: m.worker,
            samples: m.samples,
            loading: m.loading,
            tabs: windowTabs(m.bytes),
          })
      }
    }
    void tick()
    const t = setInterval(() => void tick(), 2000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [native, changed, changedStatus, changedRuns, changedImports])
  useEffect(
    () => () => {
      delete (window as MemoryWindow).flowstateMemory
    },
    [],
  )
  // the desktop app shows nothing until its measurements arrive (not the browser estimate)
  if (!r || !engine || native !== r.measured) return null
  // a run is as tight as the fuller of the two engines it uses
  const level: Pressure =
    r.level ??
    pressure({ usedBytes: Math.max(r.usedBytes, r.workerBytes ?? 0), limitBytes: r.limitBytes })
  const over = !r.measured && r.usedBytes > r.limitBytes
  const workerOver = !r.measured && (r.workerBytes ?? 0) > r.limitBytes
  const pct = Math.min(100, Math.round((r.usedBytes / Math.max(1, r.limitBytes)) * 100))
  const title = r.measured
    ? `FlowState (the engine and the window) uses ${fmtGB(r.usedBytes, true)} of the computer's ${fmtGB(r.limitBytes, true)} memory; ${fmtGB(r.freeBytes ?? 0, true)} is free. It uses ${r.cpu}% of the processor; the whole computer is at ${r.systemCpu}%.`
    : browserTip(r, over, workerOver)
  return (
    <span
      className="fs-status-res"
      data-testid="resource-meter"
      data-level={level}
      data-tip={title}
      aria-label={`${title}${level === 'ok' ? '' : level === 'warn' ? ' Memory is getting full.' : ' Memory is almost full.'}`}
      role="img"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users reach the tooltip
      tabIndex={0}
    >
      <span className="fs-res-bar" aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="fs-num">
        {level !== 'ok' && '⚠ '}
        {r.measured ? 'RAM ' : 'Memory ~'}
        {fmtGB(r.usedBytes, r.measured)}
        {!r.measured && ` of ${fmtGB(r.limitBytes)}`}
        {over && ' (over)'}
      </span>
      {r.cpu !== null && <span className="fs-num">CPU {r.cpu}%</span>}
      {!r.measured && working && <span className="fs-num">working…</span>}
    </span>
  )
}

function browserTip(r: Reading, over: boolean, workerOver: boolean): string {
  const n = r.samples ?? 0
  const samples = `${n} sample${n === 1 ? '' : 's'}${r.loading ? ` (${r.loading} still loading, counted already)` : ''}`
  const run = r.runBytes
    ? ` and the analysis running now (${fmtGB(r.runBytes)} here; ${fmtGB(r.workerBytes ?? 0)} in the analysis engine, which has a memory of its own with the same budget)`
    : '. An analysis works in a memory of its own besides this one'
  const parts = [
    `Estimated memory of the browser engine that holds the samples: ${fmtGB(r.usedBytes)} of about ${fmtGB(r.limitBytes)} it can use (each engine's memory is capped at 4 GB).`,
    `Counted: the engine itself, the ${samples} with their working copies${run}. It is an estimate, not a reading.`,
  ]
  if (over)
    parts.push(
      'The samples are over that budget (loaded anyway): plots and analyses may fail with an out-of-memory error.',
    )
  else if (workerOver) parts.push('The analysis running now is over that budget and may fail.')
  if (r.tabs)
    parts.push(
      `All ${r.tabs.n} FlowState tabs in this window: ${fmtGB(r.tabs.bytes)} in total (each tab has its own engine; the computer's memory is shared).`,
    )
  parts.push('The desktop app has no such limit.')
  return parts.join(' ')
}
