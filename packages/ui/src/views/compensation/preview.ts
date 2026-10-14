import type { CompSpec } from '@flowstate/schemas'
import { useWorkspace } from '@flowstate/state'
import { useEffect, useState } from 'react'
import { useRuntime } from '../../runtime'
import { specKey } from './groups'

export interface CompPreview {
  /** Engine sample to plot: the sample itself, or a private copy compensated with the previewed matrix. */
  engineId: string | undefined
  /** Bumped whenever the compensation of `engineId` changes. */
  version: number
  error: string | null
}

/**
 * Preview a sample compensated with `spec`. When the sample's data already use that matrix this is
 * the sample itself (so gating and the preview agree); otherwise an engine-only copy of the
 * uncompensated events is made once and recompensated as the matrix is edited, leaving the data
 * the rest of the app sees untouched.
 */
export function useCompPreview(sampleId: string | undefined, spec: CompSpec | null): CompPreview {
  const engine = useRuntime((s) => s.engine)
  const eid = useRuntime((s) => (sampleId ? s.engineIds[sampleId] : undefined))
  const compV = useRuntime((s) => (sampleId ? (s.compVersion[sampleId] ?? 0) : 0))
  const applied = useWorkspace((s) => {
    const sm = sampleId ? s.doc.samples[sampleId] : undefined
    return (sm?.compensationId && s.doc.compensations[sm.compensationId]?.spec) || null
  })
  const wanted = spec ? JSON.stringify(spec) : ''
  const own = !spec || (!!applied && specKey(applied) === specKey(spec))
  const [copy, setCopy] = useState<{ source: string; id: string } | null>(null)
  /** `key`: copy|matrix last applied to the copy; `error`: why `errorKey` could not be applied. */
  const [state, setState] = useState({ key: '', version: 0, error: '', errorKey: '' })
  const needCopy = !own || copy?.source === eid

  // One copy per source sample, made the first time a matrix other than the applied one is shown.
  useEffect(() => {
    if (!engine || !eid || !needCopy) return
    let live = true
    let made: string | null = null
    engine
      .exportEvents({ sample: eid, gates: [], population: null, format: 'fcs', compensated: false })
      .then((bytes) => engine.loadFcs('compensation preview', bytes))
      .then((info) => {
        made = info.id
        if (live) setCopy({ source: eid, id: info.id })
        else void engine.unloadSample(info.id).catch(() => {})
      })
      .catch((e) => {
        if (live)
          setState((s) => ({
            ...s,
            error: e instanceof Error ? e.message : String(e),
            errorKey: '',
          }))
      })
    return () => {
      live = false
      setCopy(null)
      if (made) void engine.unloadSample(made).catch(() => {})
    }
  }, [engine, eid, needCopy])

  const copyId = copy && copy.source === eid ? copy.id : undefined
  useEffect(() => {
    if (!engine || !copyId || own || !wanted) return
    let live = true
    const t = setTimeout(() => {
      engine
        .setCompensation(copyId, JSON.parse(wanted) as CompSpec)
        .then(() => {
          if (live)
            setState((s) => ({
              key: `${copyId}|${wanted}`,
              version: s.version + 1,
              error: '',
              errorKey: '',
            }))
        })
        .catch((e) => {
          if (live)
            setState((s) => ({
              ...s,
              error: e instanceof Error ? e.message : String(e),
              errorKey: `${copyId}|${wanted}`,
            }))
        })
    }, 40)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [engine, copyId, own, wanted])

  if (own) return { engineId: eid, version: compV, error: null }
  // Until the copy has been compensated once it holds raw events, so there is nothing to show yet;
  // after that a stale plot stays up while the next edit is applied.
  const done = !!copyId && state.key.startsWith(`${copyId}|`)
  return {
    engineId: done ? copyId : undefined,
    version: state.version,
    error:
      state.error && (state.errorKey === '' || state.errorKey === `${copyId}|${wanted}`)
        ? state.error
        : null,
  }
}
