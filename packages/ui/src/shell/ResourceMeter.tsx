import { useEffect, useState } from 'react'
import { memoryEstimate, useRuntime } from '../runtime'
import { useEngine } from './EngineProvider'
import {
  fmtGB,
  fromNative,
  type NativeResources,
  type Pressure,
  pressure,
  type ResourceReading,
} from './resources'

type Reading = ResourceReading & {
  systemCpu?: number
  freeBytes?: number
  level?: Pressure
  /** Part of the estimate that is the working memory of analysis runs going now. */
  runBytes?: number
}

/**
 * Status-bar readout of memory and processor use. The desktop app measures its own process and the
 * computer; a browser cannot see either, so it shows an estimate of the memory the loaded data
 * takes in the engine against the engine's budget, and whether work is running.
 */
export function ResourceMeter() {
  const engine = useEngine()
  const [r, setR] = useState<Reading | null>(null)
  const working = useRuntime(
    (s) => s.loading !== null || s.importing > 0 || Object.keys(s.runBytes).length > 0,
  )
  const native = engine?.kind === 'tauri'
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
        if (live)
          setR({
            usedBytes: m.bytes,
            limitBytes: m.budget,
            cpu: null,
            measured: false,
            runBytes: m.runs,
          })
      }
    }
    void tick()
    const t = setInterval(() => void tick(), 2000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [native])
  // the desktop app shows nothing until its measurements arrive (not the browser estimate)
  if (!r || !engine || native !== r.measured) return null
  const level: Pressure = r.level ?? pressure(r)
  const pct = Math.min(100, Math.round((r.usedBytes / Math.max(1, r.limitBytes)) * 100))
  const title = r.measured
    ? `FlowState (the engine and the window) uses ${fmtGB(r.usedBytes, true)} of the computer's ${fmtGB(r.limitBytes, true)} memory; ${fmtGB(r.freeBytes ?? 0, true)} is free. It uses ${r.cpu}% of the processor; the whole computer is at ${r.systemCpu}%.`
    : `Estimated memory of the browser engine: ${fmtGB(r.usedBytes)} of about ${fmtGB(r.limitBytes)} it can hold. Counted: the app itself, the loaded data with its working copies${r.runBytes ? `, and the analysis running now (${fmtGB(r.runBytes)})` : ' and, while an analysis runs, its working memory'}. It is an estimate, not a reading.${r.usedBytes > r.limitBytes ? ' The data is over that budget (loaded anyway): the tab may slow down or crash.' : ''} The desktop app has no such limit.`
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
        {!r.measured && r.usedBytes > r.limitBytes && ' (over)'}
      </span>
      {r.cpu !== null && <span className="fs-num">CPU {r.cpu}%</span>}
      {!r.measured && working && <span className="fs-num">working…</span>}
    </span>
  )
}
