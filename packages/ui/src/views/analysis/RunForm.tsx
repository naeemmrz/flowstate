import type { AnalysisKind } from '@flowstate/engine'
import type { Dim, ParamInfo, TransformSpec } from '@flowstate/schemas'
import { gatePath, mappedParam, transformFor, useWorkspace } from '@flowstate/state'
import { useAtomValue, useSetAtom } from 'jotai'
import { AlertTriangle, Play } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { loadedEventBytes, useRuntime } from '../../runtime'
import { capForTotal, runMemoryProblem } from '../../runtime/runMemory'
import { deleteRun, runAnalysis } from '../../runtime/steps'
import { selectedGroupAtom, selectedSampleAtom } from '../../shell/atoms'
import { useEngine } from '../../shell/EngineProvider'
import { launcherKindAtom, runSelectedAtom, runTimingsAtom } from './atoms'
import {
  analysisTransform,
  buildSpec,
  DEFAULT_SEED,
  defaultOptions,
  defaultRunSamples,
  engineMessage,
  estimateSeconds,
  type FeatureTransformType,
  type FormState,
  featureTransformType,
  formatRange,
  isMarkerParam,
  kindMeta,
  leftOutText,
  maxEventsError,
  middleEllipsis,
  type OptionField,
  type OptionValues,
  optionErrors,
  optionWarnings,
  parseEventCount,
  parseSeed,
  perSampleCap,
  populationAt,
  populationOptions,
  runHint,
  seedError,
  sharedPopulations,
  specFromStep,
  stepKind,
  transformLabel,
  transformOfType,
  uniqueName,
  validateForm,
} from './lib'
import { RunError } from './RunError'
import { RunProgress } from './RunProgress'
import { useRuns } from './useRuns'

/** "All events" warns when the upper estimate passes this many seconds. */
const ALL_EVENTS_WARN_S = 5 * 60

export function RunForm({ kind }: { kind: AnalysisKind }) {
  const meta = kindMeta(kind)
  const doc = useWorkspace((s) => s.doc)
  const selectedSample = useAtomValue(selectedSampleAtom)
  const selectedGroup = useAtomValue(selectedGroupAtom)
  const setLauncher = useSetAtom(launcherKindAtom)
  const setRun = useSetAtom(runSelectedAtom)
  const setTimings = useSetAtom(runTimingsAtom)
  const runs = useRuns()

  const derivedNames = useMemo(
    () => new Set(doc.stepOrder.flatMap((id) => doc.steps[id]?.columns ?? [])),
    [doc.stepOrder, doc.steps],
  )

  // Every sample of the current group and the groups with its panel (never compensation controls), so multi-sample
  // runs compare like with like by default.
  const initialSamples = useMemo(
    () => defaultRunSamples(doc, doc.samples[selectedSample ?? '']?.groupId ?? selectedGroup),
    [doc, selectedGroup, selectedSample],
  )

  const [chosen, setChosen] = useState<string[]>(initialSamples)
  const [touched, setTouched] = useState(false)
  // Follow the group (e.g. samples still importing) until the user picks samples by hand.
  useEffect(() => {
    if (!touched) setChosen(initialSamples)
  }, [initialSamples, touched])
  /** Per-sample population chosen by hand (gate id; null: all events), over `popAll`. */
  const [populations, setPopulations] = useState<Record<string, string | null>>({})
  /** "Population for all samples", by name path in each sample's group ('' : all events). */
  const [popAll, setPopAll] = useState('')
  const shared = useMemo(() => sharedPopulations(doc, chosen), [doc, chosen])
  const allPath = shared.find((o) => o.key === popAll)?.path ?? []
  /** A sample's population: its own pick, else `popAll` in its group (undefined: not there). */
  const popOf = (id: string): string | null | undefined =>
    id in populations ? (populations[id] ?? null) : populationAt(doc, id, allPath)
  const lacking = chosen.filter((id) => popOf(id) === undefined)
  const [allEvents, setAllEvents] = useState(false)
  const [maxEvents, setMaxEvents] = useState(meta.defaultMax)
  // the box keeps what was typed ("20,000"); the number follows it on every keystroke
  const [capText, setCapText] = useState(String(meta.defaultMax))
  // a second run of a kind starts with the last one's seed and consensus setting, so it is
  // reproduced as run unless changed here
  const [prev] = useState(() => {
    const r = runs.find((x) => stepKind(x.step) === kind)
    return r ? specFromStep(r.step) : null
  })
  const [seedText, setSeedText] = useState(() =>
    prev && prev.seed !== DEFAULT_SEED ? String(prev.seed) : '',
  )
  const seed = parseSeed(seedText)
  const [options, setOptions] = useState<OptionValues>(() => {
    const o = defaultOptions(kind)
    if (prev && 'consensus' in o && typeof prev.options.consensus === 'boolean')
      o.consensus = prev.options.consensus
    return o
  })
  const [name, setName] = useState(() =>
    uniqueName(
      meta.title,
      runs.map((r) => r.step.name),
    ),
  )
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [stepId, setStepId] = useState<string | null>(null)
  // The step of a failed run stays in the Runs list; the form keeps its settings and Retry replaces it.
  const [failedId, setFailedId] = useState<string | null>(null)
  const lastStep = useRef<string | null>(null)
  const started = useRef(0)
  const formRef = useRef<HTMLFormElement>(null)
  const noteRef = useRef<HTMLDivElement>(null)

  // On a short window the form opens under the fold: bring it up so the settings sit above the Run bar.
  useEffect(() => {
    const el = formRef.current
    const box = el?.closest('.fs-an')
    if (!el || !box) return
    const r = el.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    if (r.bottom > b.bottom) el.scrollIntoView({ block: r.height > b.height ? 'start' : 'end' })
  }, [])

  // Parameters every chosen sample can supply: by name, or through its channel map (a sample of
  // another panel measures "CD3 APC-H7 FLR-A" on BUV395-A). Listed under the first name they have.
  const common = useMemo(() => {
    const samples = chosen.flatMap((id) => (doc.samples[id] ? [doc.samples[id]] : []))
    const out: ParamInfo[] = []
    const seen = new Set<string>()
    for (const s of samples)
      for (const p of s.params) {
        if (seen.has(p.name)) continue
        seen.add(p.name)
        if (
          p.kind !== 'time' &&
          !derivedNames.has(p.name) &&
          samples.every((q) => mappedParam(q, p.name) !== undefined)
        )
          out.push(p)
      }
    return out
  }, [chosen, doc.samples, derivedNames])

  // With nothing in common, the samples sharing the fewest parameters with the rest are the culprits.
  const noParams = useMemo(() => {
    if (common.length > 0 || chosen.length < 2) return [] as string[]
    const names = chosen.map((id) => {
      const smp = doc.samples[id]
      const set = new Set((smp?.params ?? []).map((p) => p.name))
      for (const from of Object.keys(smp?.paramMap ?? {}))
        if (smp && mappedParam(smp, from)) set.add(from)
      return set
    })
    if (names.length === 0) return []
    const lacking: string[] = []
    // A sample is a culprit when dropping it would leave parameters in common.
    chosen.forEach((id, i) => {
      const rest = names.filter((_, j) => j !== i)
      const left = [...(rest[0] ?? [])].filter((n) => rest.every((s) => s.has(n)))
      if (left.length > 0 || names[i]?.size === 0) lacking.push(doc.samples[id]?.name ?? id)
    })
    return lacking
  }, [common, chosen, doc.samples])

  const refSample = chosen[0] ?? ''
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [overrides, setOverrides] = useState<Record<string, TransformSpec>>({})

  // Default selection: markers (fluor / mass) on; scatter, barcodes, DNA and technical channels off.
  const leftOut = useMemo(() => leftOutText(common), [common])
  useEffect(() => {
    setChecked((cur) => {
      const next: Record<string, boolean> = {}
      for (const p of common) next[p.name] = cur[p.name] ?? isMarkerParam(p)
      return next
    })
  }, [common])

  const infoOf = (param: string): ParamInfo | undefined => common.find((p) => p.name === param)
  // analysis default (asinh / linear scatter), not the display transform of the workspace
  const transformOf = (param: string): TransformSpec => {
    const info = infoOf(param)
    return (
      overrides[param] ?? (info ? analysisTransform(info) : transformFor(doc, refSample, param))
    )
  }

  const params: Dim[] = common
    .filter((p) => checked[p.name])
    .map((p) => ({ param: p.name, transform: transformOf(p.name) }))

  const totalEvents = chosen.reduce((n, id) => n + (doc.samples[id]?.nEvents ?? 0), 0)
  const capError = allEvents ? undefined : maxEventsError(kind, maxEvents)
  const sizes = chosen.map((id) => doc.samples[id]?.nEvents ?? 0)
  const cap = capError ? 0 : perSampleCap(kind, maxEvents, chosen.length, sizes)
  const fitEvents = allEvents
    ? totalEvents
    : chosen.reduce((n, id) => n + Math.min(cap, doc.samples[id]?.nEvents ?? 0), 0)
  const takenNames = useMemo(
    () =>
      new Set<string>([
        ...runs.filter((r) => r.step.id !== failedId).map((r) => r.step.name),
        ...derivedNames,
      ]),
    [runs, derivedNames, failedId],
  )
  const runNames = useMemo(
    () => runs.filter((r) => r.step.id !== failedId).map((r) => r.step.name),
    [runs, failedId],
  )
  const paramNames = useMemo(() => {
    const s = new Set<string>()
    for (const id of chosen) for (const p of doc.samples[id]?.params ?? []) s.add(p.name)
    return s
  }, [chosen, doc.samples])
  const fieldErrors = optionErrors(kind, options, fitEvents, params.length)
  const fieldWarnings = optionWarnings(kind, options)
  // a cap above what the samples hold just means every event
  const capped =
    !allEvents && !capError && (meta.capTotal ? maxEvents : cap) > 0 && fitEvents >= totalEvents
  // estimate from valid values only (an out-of-range k must not give an absurd time)
  const validOptions = Object.fromEntries(
    Object.entries(options).filter(([k]) => !fieldErrors[k]),
  ) as Record<string, unknown>
  const eta = estimateSeconds(kind, fitEvents, params.length, validOptions, totalEvents)
  const allEta = estimateSeconds(kind, totalEvents, params.length, validOptions)
  const seedProblem = seedError(seed)
  // what the browser engine cannot hold: refuse before the run traps (the desktop app has no limit)
  const engine = useEngine()
  useRuntime((s) => s.engineIds) // re-evaluated as samples load
  const memProblem =
    engine?.kind === 'wasm' && !capError && params.length > 0
      ? runMemoryProblem(
          {
            kind,
            total: totalEvents,
            fit: fitEvents,
            params: params.length,
            options: validOptions,
          },
          loadedEventBytes(),
        )
      : null
  // the suggestion counts fitted events in total; the field may count them per sample
  const memCap =
    memProblem?.suggest == null
      ? null
      : meta.capTotal
        ? memProblem.suggest
        : capForTotal(memProblem.suggest, sizes)
  const mixedScales =
    params.some((p) => p.transform.type === 'linear') &&
    params.some((p) => p.transform.type !== 'linear')

  const form: FormState = {
    kind,
    name,
    inputs: chosen.map((sampleId) => {
      const smp = doc.samples[sampleId]
      // a sample that measures a parameter on another channel runs on that channel
      const own = params.map((d) => ({
        ...d,
        param: (smp && mappedParam(smp, d.param)) ?? d.param,
      }))
      const mapped = own.some((d, i) => d.param !== params[i]?.param)
      return {
        sampleId,
        population: popOf(sampleId) ?? null,
        ...(mapped ? { params: own } : {}),
      }
    }),
    params,
    allEvents,
    maxEvents,
    seed,
    options,
  }
  const problems = [
    ...(lacking.length
      ? [
          `${lacking.length} chosen sample${lacking.length === 1 ? ' has' : 's have'} no ${allPath.length ? `/${allPath.join('/')}` : 'such'} population: pick theirs or untick them.`,
        ]
      : []),
    ...validateForm(form, { n: fitEvents, takenNames, paramNames, runNames }),
    ...(memProblem ? [memProblem.message] : []),
  ]
  const heavyWarning = allEvents && allEta[1] > ALL_EVENTS_WARN_S

  const toggleSample = (id: string) => {
    setTouched(true)
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))
  }
  /** Tick or untick every sample of a group. */
  const toggleGroup = (ids: string[], on: boolean) => {
    setTouched(true)
    setChosen((c) =>
      on ? [...c, ...ids.filter((id) => !c.includes(id))] : c.filter((x) => !ids.includes(x)),
    )
  }
  // samples listed under their groups, groups in workspace order (samples of unknown groups last)
  const sampleGroups = useMemo(() => {
    const out: { id: string; name: string; controls: boolean; ids: string[] }[] = []
    for (const gid of doc.groupOrder) {
      const g = doc.groups[gid]
      const ids = doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === gid)
      if (g && ids.length) out.push({ id: gid, name: g.name, controls: !!g.controls, ids })
    }
    const rest = doc.sampleOrder.filter((id) => !doc.groups[doc.samples[id]?.groupId ?? ''])
    if (rest.length) out.push({ id: '', name: 'Other samples', controls: false, ids: rest })
    return out
  }, [doc.groupOrder, doc.groups, doc.sampleOrder, doc.samples])
  // the latest run's samples and populations, offered as a one-click start
  const lastRun = [...runs].reverse().find((r) => r.step.sampleIds.some((id) => doc.samples[id]))
  const sameAsLast = () => {
    if (!lastRun) return
    const inputs =
      (lastRun.step.request as { inputs?: { sample: string; population: string | null }[] })
        .inputs ?? []
    const ids = inputs.map((i) => i.sample).filter((id) => doc.samples[id])
    const pathOf = (i: { sample: string; population: string | null }) =>
      JSON.stringify(
        i.population
          ? gatePath(doc.groups[doc.samples[i.sample]?.groupId ?? '']?.gates ?? {}, i.population)
          : [],
      )
    const keys = new Set(inputs.filter((i) => doc.samples[i.sample]).map(pathOf))
    setTouched(true)
    setChosen(ids)
    if (keys.size === 1) {
      const k = [...keys][0] ?? '[]'
      setPopAll(k === '[]' ? '' : k)
      setPopulations({})
    } else {
      setPopAll('')
      setPopulations(Object.fromEntries(inputs.map((i) => [i.sample, i.population])))
    }
  }

  const setType = (param: string, type: FeatureTransformType) => {
    const info = common.find((p) => p.name === param)
    if (!info) return
    const cur = transformOf(param)
    const ws = transformFor(doc, refSample, param)
    const co = cur.type === 'asinh' ? cur.cofactor : info.kind === 'mass' ? 5 : 150
    setOverrides((o) => ({ ...o, [param]: transformOfType(type, ws, info, co) }))
  }

  const run = async () => {
    setError(null)
    if (problems.length) return setError(problems[0] ?? 'Check the form.')
    if (failedId) {
      if (useWorkspace.getState().doc.steps[failedId]) deleteRun(failedId)
      setFailedId(null)
    }
    setRunning(true)
    started.current = Date.now()
    lastStep.current = null
    try {
      const id = await runAnalysis(buildSpec(form, sizes), (sid) => {
        lastStep.current = sid
        setStepId(sid)
      })
      const took = Date.now() - started.current
      setTimings((t) => ({ ...t, [id]: took }))
      setRun(id)
      setLauncher(null)
    } catch (e) {
      setError(engineMessage(e instanceof Error ? e.message : String(e)))
      const sid = lastStep.current
      if (sid && useWorkspace.getState().doc.steps[sid]) setFailedId(sid)
    } finally {
      setRunning(false)
      setStepId(null)
    }
  }

  // Progress and errors sit above the Run bar, which stays last so nothing hides under it.
  const note = (running && stepId) || error
  useEffect(() => {
    if (note) noteRef.current?.scrollIntoView({ block: 'nearest' })
  }, [note])

  return (
    <form
      ref={formRef}
      className="fs-an-form"
      noValidate
      aria-label={`${meta.title} settings`}
      onSubmit={(e) => {
        e.preventDefault()
        void run()
      }}
    >
      <div className="fs-an-form-head">
        <h3>{meta.title}</h3>
        <p className="fs-hint">{meta.blurb}</p>
      </div>

      <div className="fs-an-cols">
        <fieldset className="fs-an-fieldset" disabled={running}>
          <legend>Samples and populations</legend>
          {doc.sampleOrder.length === 0 && (
            <p className="fs-hint">Import samples in the Workspace first.</p>
          )}
          {doc.sampleOrder.length > 0 && (
            <div className="fs-an-popall">
              <label className="fs-an-field">
                <span>Population for all samples</span>
                <select
                  className="fs-an-select"
                  aria-label="Population for all samples"
                  value={popAll}
                  onChange={(e) => {
                    setPopAll(e.target.value)
                    setPopulations({})
                  }}
                >
                  {shared.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.missing.length ? `${o.label} (not in ${o.missing.join(', ')})` : o.label}
                    </option>
                  ))}
                </select>
              </label>
              {lastRun && (
                <button type="button" className="fs-an-btn fs-an-btn-quiet" onClick={sameAsLast}>
                  Same samples as {middleEllipsis(lastRun.step.name, 24)}
                </button>
              )}
            </div>
          )}
          <ul className="fs-an-list fs-an-list-samples">
            {sampleGroups.map((g) => {
              const n = g.ids.filter((id) => chosen.includes(id)).length
              return (
                <li key={g.id || 'other'} className="fs-an-samplegroup">
                  <label className="fs-an-check fs-an-grouprow">
                    <input
                      type="checkbox"
                      aria-label={`All samples of ${g.name}`}
                      checked={n === g.ids.length}
                      ref={(el) => {
                        if (el) el.indeterminate = n > 0 && n < g.ids.length
                      }}
                      onChange={() => toggleGroup(g.ids, n < g.ids.length)}
                    />
                    <span className="fs-an-samplename">{g.name}</span>
                    {g.controls && <span className="fs-an-muted">controls</span>}
                    <span className="fs-num fs-an-muted">
                      {n}/{g.ids.length}
                    </span>
                  </label>
                  <ul className="fs-an-list">
                    {g.ids.map((id) => {
                      const s = doc.samples[id]
                      if (!s) return null
                      const on = chosen.includes(id)
                      const opts = populationOptions(doc.groups[s.groupId])
                      const pop = popOf(id)
                      return (
                        <li key={id} className="fs-an-samplerow">
                          <label className="fs-an-check">
                            <input type="checkbox" checked={on} onChange={() => toggleSample(id)} />
                            <span className="fs-an-samplename" title={s.name}>
                              {middleEllipsis(s.name, 40)}
                            </span>
                            <span className="fs-num fs-an-muted">{s.nEvents.toLocaleString()}</span>
                          </label>
                          {on && (
                            <select
                              className="fs-an-select"
                              aria-label={`Population for ${s.name}`}
                              aria-invalid={pop === undefined ? true : undefined}
                              value={pop ?? ''}
                              onChange={(e) =>
                                setPopulations((p) => ({ ...p, [id]: e.target.value || null }))
                              }
                            >
                              {pop === undefined && <option value="">(missing: choose)</option>}
                              {opts.map((o) => (
                                <option key={o.id ?? 'all'} value={o.id ?? ''}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </li>
              )
            })}
          </ul>
        </fieldset>

        <fieldset className="fs-an-fieldset" disabled={running}>
          <legend>Parameters</legend>
          {common.length === 0 && (
            <p className="fs-hint">
              {noParams.length > 0
                ? `No parameters shared by the chosen samples. ${noParams.length === 1 ? 'This sample has' : 'These samples have'} none that the others share: ${noParams.join(', ')}. Untick ${noParams.length === 1 ? 'it' : 'them'}, or import the right files.`
                : 'No parameters shared by the chosen samples: an analysis runs on channels that every chosen sample has. Untick the samples from another panel above.'}
            </p>
          )}
          <ul className="fs-an-list">
            {common.map((p) => {
              const t = transformOf(p.name)
              const ws = transformFor(doc, refSample, p.name)
              const type = featureTransformType(t, ws)
              return (
                <li key={p.name} className="fs-an-paramrow">
                  <label className="fs-an-check">
                    <input
                      type="checkbox"
                      checked={checked[p.name] ?? false}
                      onChange={(e) => setChecked((c) => ({ ...c, [p.name]: e.target.checked }))}
                    />
                    <span
                      className="fs-an-paramname"
                      title={p.stain ? `${p.name} · ${p.stain}` : p.name}
                    >
                      {p.stain && p.stain !== p.name ? `${p.name} · ${p.stain}` : p.name}
                    </span>
                  </label>
                  <select
                    className="fs-an-select fs-an-select-sm"
                    aria-label={`Transform for ${p.name}`}
                    title={
                      type === 'workspace' ? `Workspace (${transformLabel(ws)})` : transformLabel(t)
                    }
                    disabled={!checked[p.name]}
                    value={type}
                    onChange={(e) => setType(p.name, e.target.value as FeatureTransformType)}
                  >
                    <option value="workspace">{`Workspace (${transformLabel(ws)})`}</option>
                    <option value="asinh">asinh</option>
                    <option value="logicle">logicle</option>
                    <option value="linear">linear</option>
                  </select>
                  {t.type === 'asinh' && type === 'asinh' && (
                    <input
                      className="fs-an-input fs-an-input-sm fs-num"
                      type="number"
                      min={0.1}
                      step={1}
                      aria-label={`asinh cofactor for ${p.name}`}
                      value={t.cofactor}
                      disabled={!checked[p.name]}
                      onChange={(e) =>
                        setOverrides((o) => ({
                          ...o,
                          [p.name]: {
                            type: 'asinh',
                            cofactor: Math.max(
                              0.1,
                              Number(e.target.value) || (p.kind === 'mass' ? 5 : 150),
                            ),
                          },
                        }))
                      }
                    />
                  )}
                </li>
              )
            })}
          </ul>
          <p className="fs-hint" data-testid="feature-transform-note">
            Markers are analysed on asinh (cofactor 150 for fluorescence, 5 for mass) and scatter on
            a linear scale, whatever the display scale in Gating. Change it per parameter here.
          </p>
          {leftOut && (
            <p className="fs-hint" data-testid="markers-left-out">
              Left out of “Markers only”: {leftOut}. They tell files or cells apart by something
              other than a marker; tick one to use it.
            </p>
          )}
          {mixedScales && (
            <p className="fs-hint" role="note">
              Linear and transformed parameters are mixed, so each parameter is scaled to 0–1 before
              the run (otherwise the linear ones would dominate the distances).
            </p>
          )}
          <div className="fs-an-rowbtns">
            <button
              type="button"
              className="fs-an-btn fs-an-btn-quiet"
              onClick={() =>
                setChecked(Object.fromEntries(common.map((p) => [p.name, isMarkerParam(p)])))
              }
            >
              Markers only
            </button>
            <button
              type="button"
              className="fs-an-btn fs-an-btn-quiet"
              onClick={() => setChecked(Object.fromEntries(common.map((p) => [p.name, true])))}
            >
              All
            </button>
            <button
              type="button"
              className="fs-an-btn fs-an-btn-quiet"
              onClick={() => setChecked(Object.fromEntries(common.map((p) => [p.name, false])))}
            >
              None
            </button>
          </div>
        </fieldset>

        <fieldset className="fs-an-fieldset" disabled={running}>
          <legend>Settings</legend>
          <label className="fs-an-field">
            <span>Name</span>
            <input
              className="fs-an-input"
              value={name}
              aria-label="Run name"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="fs-an-field">
            <span>{meta.capTotal ? 'Events in total' : 'Events per sample'}</span>
            <div className="fs-an-inline">
              <input
                className="fs-an-input fs-num"
                type="text"
                inputMode="numeric"
                aria-label={meta.capTotal ? 'Events in total' : 'Events per sample'}
                aria-invalid={capError ? true : undefined}
                aria-errormessage={capError ? 'an-cap-err' : undefined}
                disabled={allEvents}
                value={capText}
                onChange={(e) => {
                  setCapText(e.target.value)
                  setMaxEvents(parseEventCount(e.target.value))
                }}
              />
              <label className="fs-an-check">
                <input
                  type="checkbox"
                  checked={allEvents}
                  onChange={(e) => setAllEvents(e.target.checked)}
                />
                <span>All</span>
              </label>
            </div>
            {capError && (
              <small id="an-cap-err" className="fs-an-fielderr" role="alert">
                {capError}
              </small>
            )}
            {capped && totalEvents > 0 && (
              <small className="fs-hint" data-testid="cap-all">
                {`More than the ${totalEvents.toLocaleString()} events the samples hold: all events are used.`}
              </small>
            )}
            {meta.capTotal && !allEvents && !capError && !capped && chosen.length > 1 && (
              <small className="fs-hint">
                Split across the {chosen.length} samples: up to {cap.toLocaleString()} each.
              </small>
            )}
          </div>
          {heavyWarning && (
            <p className="fs-an-warn" role="alert">
              <AlertTriangle size={14} /> Running on all {totalEvents.toLocaleString()} events is
              estimated at {formatRange(allEta)} in the browser and needs a lot of memory.
              Downsampling to {meta.defaultMax.toLocaleString()}
              {meta.capTotal ? ' in total' : ' per sample'} is usually enough.
            </p>
          )}
          {memProblem && (
            <p className="fs-an-warn" role="alert" data-testid="run-memory-warning">
              <AlertTriangle size={14} /> {memProblem.message}
              {memProblem.suggest !== null && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="fs-an-btn fs-an-btn-quiet"
                    data-testid="run-memory-use"
                    onClick={() => {
                      setAllEvents(false)
                      setMaxEvents(memCap ?? 0)
                      setCapText(String(memCap))
                    }}
                  >
                    Use {(memCap ?? 0).toLocaleString()} events
                    {meta.capTotal ? '' : ' per sample'}
                  </button>
                </>
              )}
            </p>
          )}
          <div className="fs-an-field">
            <label htmlFor="an-seed">Seed</label>
            <input
              id="an-seed"
              className="fs-an-input fs-num"
              type="text"
              inputMode="numeric"
              placeholder={String(DEFAULT_SEED)}
              aria-describedby="an-seed-help"
              aria-invalid={seedProblem ? true : undefined}
              aria-errormessage={seedProblem ? 'an-seed-err' : undefined}
              value={seedText}
              onChange={(e) => setSeedText(e.target.value)}
            />
            {seedProblem && (
              <small id="an-seed-err" className="fs-an-fielderr" role="alert">
                {seedProblem}
              </small>
            )}
            <small id="an-seed-help" className="fs-hint">
              Whole number from 0 to 4,294,967,295; empty uses {DEFAULT_SEED}. Same seed and inputs
              always give the same result.
            </small>
          </div>
          {meta.fields.map((f) => (
            <OptionInput
              key={f.key}
              field={f}
              value={options[f.key]}
              error={fieldErrors[f.key]}
              warning={fieldWarnings[f.key]}
              onChange={(v) => setOptions((o) => ({ ...o, [f.key]: v }))}
            />
          ))}
        </fieldset>
      </div>

      {note && (
        <div className="fs-an-formnote" ref={noteRef}>
          {running && stepId && (
            <div className="fs-an-progress" role="status">
              <RunProgress stepId={stepId} name={name} />
              <p className="fs-hint">
                The run computes in the background: Gating and the other views stay usable, and you
                can close this form; the run keeps going in the Runs list.
              </p>
            </div>
          )}
          {error &&
            (error === 'Run cancelled.' ? (
              <p className="fs-hint fs-an-cancelled" role="status">
                {error}
              </p>
            ) : (
              <RunError message={error} onRetry={() => void run()} busy={running} />
            ))}
        </div>
      )}

      <div className="fs-an-formfoot">
        <button
          type="submit"
          className="fs-an-btn fs-an-btn-primary"
          disabled={running || problems.length > 0}
        >
          <Play size={14} /> {running ? 'Running…' : 'Run'}
        </button>
        <button
          type="button"
          className="fs-an-btn"
          disabled={running}
          onClick={() => setLauncher(null)}
        >
          Close
        </button>
        <span className="fs-an-muted" aria-live="polite">
          {params.length} parameter{params.length === 1 ? '' : 's'} · {fitEvents.toLocaleString()}{' '}
          events · est. {formatRange(eta)}
        </span>
        {!running && problems.length > 0 && (
          <p className="fs-hint fs-an-runhint" role="note" data-testid="run-hint">
            {runHint(form, problems)}
          </p>
        )}
      </div>
    </form>
  )
}

function OptionInput({
  field,
  value,
  error,
  warning,
  onChange,
}: {
  field: OptionField
  value: number | string | boolean | undefined
  error?: string | undefined
  warning?: string | undefined
  onChange: (v: number | string | boolean | undefined) => void
}) {
  const id = useId()
  const help = `${id}-help`
  const errId = `${id}-err`
  if (field.kind === 'bool') {
    return (
      <div className="fs-an-field">
        <label className="fs-an-check" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            aria-describedby={help}
            checked={Boolean(value)}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>{field.label}</span>
        </label>
        <small id={help} className="fs-hint">
          {field.help}
        </small>
      </div>
    )
  }
  if (field.kind === 'select') {
    return (
      <div className="fs-an-field">
        <label htmlFor={id}>{field.label}</label>
        <select
          id={id}
          className="fs-an-select"
          aria-describedby={help}
          value={String(value ?? field.default ?? '')}
          onChange={(e) => onChange(e.target.value)}
        >
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <small id={help} className="fs-hint">
          {field.help}
        </small>
      </div>
    )
  }
  return (
    <div className="fs-an-field">
      <label htmlFor={id}>{field.label}</label>
      <input
        id={id}
        className="fs-an-input fs-num"
        type="number"
        min={field.min}
        max={field.max}
        step={field.step}
        aria-describedby={help}
        placeholder={field.default === undefined ? 'auto' : undefined}
        aria-invalid={error ? true : undefined}
        aria-errormessage={error ? errId : undefined}
        value={value === undefined ? '' : String(value)}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
      />
      {error && (
        <small id={errId} className="fs-an-fielderr" role="alert">
          {error}
        </small>
      )}
      {!error && warning && (
        <small className="fs-an-fieldwarn" role="note">
          {warning}
        </small>
      )}
      <small id={help} className="fs-hint">
        {field.help}
      </small>
    </div>
  )
}
