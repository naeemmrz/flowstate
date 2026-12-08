import {
  type Mapper,
  makeMapper,
  type Pt,
  pileLabel,
  pointInPolygon,
  viridis,
} from '@flowstate/plot-engine'
import type { Dim, Tick } from '@flowstate/schemas'
import { newId, transformFor, useWorkspace } from '@flowstate/state'
import { useAtom, useSetAtom } from 'jotai'
import { Lasso, Pentagon, Square, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useRuntime } from '../../runtime'
import {
  selectedGateAtom,
  selectedPopAtom,
  selectedSampleAtom,
  toastAtom,
  viewAtom,
} from '../../shell/atoms'
import { useEngine } from '../../shell/EngineProvider'
import { clampOf } from '../gating/usePlotData'
import { clusterSelectedAtom } from './atoms'
import { HeightGrip } from './HeightGrip'
import {
  categoricalColor,
  clip,
  middleEllipsis,
  niceTicks,
  populationOptions,
  simplifyPath,
} from './lib'
import { type Clamp, colourRange, dataRange, edgePiles, loadCloud, type PointCloud } from './points'
import {
  EMBEDDED_SUFFIX,
  embeddedGate,
  isEmbeddedGate,
  legendTicks,
  runCoverage,
  sharedInputPopulation,
} from './results'
import type { Run } from './useRuns'
import { useStoredSize } from './useStoredSize'

const MARGIN = { left: 56, right: 14, top: 10, bottom: 38 }
const MAX_POINTS = 40_000
const SEED = 20_240_601

type Tool = 'none' | 'lasso' | 'polygon' | 'rect'

export interface EmbeddingPlotProps {
  run: Run
  /** Parameter names that are derived columns (always plotted on a linear scale). */
  derived: Set<string>
  /** Derived columns that hold cluster ids (coloured categorically). */
  clusterColumns: Set<string>
  /** Display labels (`BUV395-A · CD3`) by parameter name. */
  labels?: Record<string, string>
  /** Names of this run's cluster gates, by cluster id. */
  clusterNames?: ReadonlyMap<number, string> | undefined
  /** Names of other runs' cluster gates, by their cluster column. */
  namesByColumn?: ReadonlyMap<string, ReadonlyMap<number, string>> | undefined
}

const NONE = '__none__'
/** Colour by the sample each event comes from, or by one of the samples' tags. */
const BY_SAMPLE = '__sample__'
const BY_TAG = '__tag:'

export function EmbeddingPlot({
  run,
  derived,
  clusterColumns,
  labels = {},
  clusterNames,
  namesByColumn,
}: EmbeddingPlotProps) {
  const label = (p: string) => labels[p] ?? p
  const engine = useEngine()
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const engineIds = useRuntime((s) => s.engineIds)
  const [clusterSel, setClusterSel] = useAtom(clusterSelectedAtom)
  const setToast = useSetAtom(toastAtom)
  const setView = useSetAtom(viewAtom)
  const setSelSample = useSetAtom(selectedSampleAtom)
  const setSelPop = useSetAtom(selectedPopAtom)
  const setSelGate = useSetAtom(selectedGateAtom)

  const sampleIds = run.step.sampleIds.filter((id) => doc.samples[id])
  const [sampleChoice, setSampleChoice] = useState<string>('all')
  const targets = sampleChoice === 'all' ? sampleIds : sampleIds.filter((i) => i === sampleChoice)
  const refId = targets[0] ?? sampleIds[0] ?? ''

  const params = useMemo(() => {
    const first = doc.samples[refId]?.params ?? []
    return first.filter((p) => p.kind !== 'time')
  }, [doc.samples, refId])

  const defaultAxes = useMemo((): [string, string] => {
    const e = run.columns?.embedding
    if (e) return e
    const markers = params.filter((p) => p.kind === 'fluor' || p.kind === 'mass')
    const a = markers[0]?.name ?? params[0]?.name ?? ''
    const b = markers[1]?.name ?? params[1]?.name ?? a
    return [a, b]
  }, [run.columns, params])

  const [xParam, setX] = useState(defaultAxes[0])
  const [yParam, setY] = useState(defaultAxes[1])
  const [colourBy, setColourBy] = useState<string>(run.columns?.cluster ?? NONE)
  // Reset axes when switching run.
  const runId = run.step.id
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the run changes
  useEffect(() => {
    setX(defaultAxes[0])
    setY(defaultAxes[1])
    setColourBy(run.columns?.cluster ?? NONE)
    setSampleChoice('all')
    setSel(null)
    setDraft([])
    setCreated(null)
  }, [runId])

  // Input markers are shown on the scale the run computed on (e.g. asinh/150), so the plot agrees
  // with the clustering and the heatmap; other parameters use the workspace scale.
  const runDims = useMemo(
    () => new Map(((run.step.request as { params?: Dim[] }).params ?? []).map((d) => [d.param, d])),
    [run.step.request],
  )
  const dimOf = (param: string): Dim =>
    derived.has(param)
      ? { param, transform: { type: 'linear' } }
      : (runDims.get(param) ?? { param, transform: transformFor(doc, refId, param) })
  const xDim = dimOf(xParam)
  const yDim = dimOf(yParam)
  const byMeta = colourBy === BY_SAMPLE || colourBy.startsWith(BY_TAG)
  const cDim = colourBy === NONE || byMeta ? null : dimOf(colourBy)
  const categorical = colourBy !== NONE && clusterColumns.has(colourBy)
  const tagKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const id of sampleIds)
      for (const k of Object.keys(doc.samples[id]?.tags ?? {})) keys.add(k)
    return [...keys].sort((a, b) => a.localeCompare(b))
  }, [doc.samples, sampleIds])
  // Samples in the order loadCloud loads them (cloud.sample indexes this list).
  const loadedIds = targets.filter((t) => engineIds[t])
  const metaKey = JSON.stringify([
    colourBy,
    loadedIds.map((id) =>
      colourBy === BY_SAMPLE
        ? (doc.samples[id]?.name ?? id)
        : (doc.samples[id]?.tags[colourBy.slice(BY_TAG.length)] ?? ''),
    ),
  ])
  /** Legend levels and the level of every loaded sample, when colouring by sample or tag. */
  const meta = useMemo(() => {
    if (!byMeta) return null
    const values = (JSON.parse(metaKey) as [string, string[]])[1].map((v) => v || '(no value)')
    const levels = [...new Set(values)].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    )
    return { levels, ofSample: values.map((v) => levels.indexOf(v)) }
  }, [byMeta, metaKey])

  // ---- data
  const [cloud, setCloud] = useState<PointCloud | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reqKey = JSON.stringify([xDim, yDim, cDim, targets.map((t) => engineIds[t])])
  const seq = useRef(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reqKey encodes the inputs
  useEffect(() => {
    if (!engine || run.status !== 'ready') return
    const sources = targets.flatMap((t) => (engineIds[t] ? [{ eid: engineIds[t] as string }] : []))
    if (sources.length === 0 || !xParam || !yParam) return
    const mine = ++seq.current
    setBusy(true)
    setError(null)
    loadCloud(engine, sources, xDim, yDim, cDim, MAX_POINTS, SEED)
      .then((c) => {
        if (mine === seq.current) setCloud(c)
      })
      .catch((e) => {
        if (mine === seq.current) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (mine === seq.current) setBusy(false)
      })
  }, [engine, reqKey, run.status])

  // ---- geometry
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [plotH, setPlotH] = useStoredSize('fs.an.plotH', 560)
  const [size, setSize] = useState({ w: 560, h: 420 })
  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () =>
      setSize({ w: Math.max(260, el.clientWidth), h: Math.max(240, el.clientHeight) })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const box = useMemo(
    () => ({
      x: MARGIN.left,
      y: MARGIN.top,
      w: Math.max(60, size.w - MARGIN.left - MARGIN.right),
      h: Math.max(60, size.h - MARGIN.top - MARGIN.bottom),
    }),
    [size.w, size.h],
  )
  // Events a clamping scale (log) piles on an axis edge: kept out of the fit, shown as edge markers.
  const [clamps, setClamps] = useState<{ key: string; x: Clamp; y: Clamp } | null>(null)
  const clampKey = JSON.stringify([xDim.transform, yDim.transform])
  // biome-ignore lint/correctness/useExhaustiveDependencies: clampKey encodes the transforms
  useEffect(() => {
    if (!engine) return
    let live = true
    void Promise.all([clampOf(engine, xDim), clampOf(engine, yDim)]).then(
      ([x, y]) => live && setClamps({ key: clampKey, x, y }),
    )
    return () => {
      live = false
    }
  }, [engine, clampKey])
  const edge = useMemo(() => {
    if (!cloud || clamps?.key !== clampKey) return null
    return edgePiles(cloud.x, cloud.y, clamps.x, clamps.y)
  }, [cloud, clamps, clampKey])
  const xr = useMemo(
    () => (cloud ? dataRange(cloud.x, 0.05, edge?.piled) : ([0, 1] as [number, number])),
    [cloud, edge],
  )
  const yr = useMemo(
    () => (cloud ? dataRange(cloud.y, 0.05, edge?.piled) : ([0, 1] as [number, number])),
    [cloud, edge],
  )
  const m: Mapper = makeMapper(box, xr, yr)

  // ---- axis ticks (engine ticks for non-linear scales)
  const [xTicks, setXTicks] = useState<Tick[] | null>(null)
  const [yTicks, setYTicks] = useState<Tick[] | null>(null)
  const xKey = JSON.stringify([xDim.transform, xr])
  const yKey = JSON.stringify([yDim.transform, yr])
  // biome-ignore lint/correctness/useExhaustiveDependencies: keys encode inputs
  useEffect(() => {
    if (!engine || xDim.transform.type === 'linear') return setXTicks(null)
    let live = true
    void engine
      .axisTicks(xDim.transform, xr)
      .then((t) => live && setXTicks(t))
      .catch(() => live && setXTicks(null))
    return () => {
      live = false
    }
  }, [engine, xKey])
  // biome-ignore lint/correctness/useExhaustiveDependencies: keys encode inputs
  useEffect(() => {
    if (!engine || yDim.transform.type === 'linear') return setYTicks(null)
    let live = true
    void engine
      .axisTicks(yDim.transform, yr)
      .then((t) => live && setYTicks(t))
      .catch(() => live && setYTicks(null))
    return () => {
      live = false
    }
  }, [engine, yKey])
  const xt: Tick[] =
    xTicks ?? niceTicks(xr[0], xr[1], 6).map((v) => ({ value: v, label: fmt(v), major: true }))
  const yt: Tick[] =
    yTicks ?? niceTicks(yr[0], yr[1], 6).map((v) => ({ value: v, label: fmt(v), major: true }))

  // ---- draw
  const cRange = useMemo(
    () => (cloud?.c && !categorical ? colourRange(cloud.c) : ([0, 1] as [number, number])),
    [cloud, categorical],
  )
  // Colour legend ticks in data units: the engine inverts the display transform for labels.
  const [cTicks, setCTicks] = useState<Tick[] | null>(null)
  const cKey = JSON.stringify([cDim?.transform, cRange, categorical])
  // biome-ignore lint/correctness/useExhaustiveDependencies: key encodes inputs
  useEffect(() => {
    if (!engine || !cDim || categorical || cDim.transform.type === 'linear') return setCTicks(null)
    let live = true
    void engine
      .axisTicks(cDim.transform, cRange)
      .then((t) => live && setCTicks(t.filter((x) => x.major)))
      .catch(() => live && setCTicks(null))
    return () => {
      live = false
    }
  }, [engine, cKey])
  const baseTicks: { value: number; label: string }[] =
    cTicks ?? niceTicks(cRange[0], cRange[1], 4).map((v) => ({ value: v, label: fmt(v) }))
  // about 26 px apart on the 180 px bar, so short labels never touch
  const colourTicks = legendTicks(baseTicks, cRange, 0.145)
  useEffect(() => {
    const cv = canvas.current
    if (!cv) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.round(size.w * dpr)
    cv.height = Math.round(size.h * dpr)
    const ctx = cv.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.w, size.h)
    if (!cloud) return
    const mm = makeMapper(box, xr, yr)
    ctx.save()
    ctx.beginPath()
    ctx.rect(box.x, box.y, box.w, box.h)
    ctx.clip()
    const r = cloud.x.length > 20_000 ? 1.1 : 1.6
    const hasSel = categorical && clusterSel !== null
    const lut = new Map<number, string>()
    const colourAt = (i: number): string => {
      if (meta) return categoricalColor(meta.ofSample[cloud.sample[i] ?? 0] ?? 0)
      const v = cloud.c?.[i]
      if (v === undefined || !Number.isFinite(v)) return 'rgba(128,128,128,0.45)'
      if (categorical) {
        const id = Math.round(v)
        let c = lut.get(id)
        if (!c) {
          c = categoricalColor(id - 1)
          lut.set(id, c)
        }
        return c
      }
      const t = (v - cRange[0]) / (cRange[1] - cRange[0])
      const [R, G, B] = viridis(t)
      return `rgb(${R},${G},${B})`
    }
    const order = Array.from({ length: cloud.x.length }, (_, i) => i)
    if (meta) {
      // points come grouped by sample: draw them in a fixed shuffled order so no level hides the rest
      let s = 1
      for (let i = order.length - 1; i > 0; i--) {
        s = (s * 1_103_515_245 + 12_345) >>> 0
        const j = s % (i + 1)
        ;[order[i], order[j]] = [order[j] as number, order[i] as number]
      }
    }
    const piled = edge?.piled
    const dim = (i: number) => hasSel && Math.round(cloud.c?.[i] ?? -1) !== clusterSel
    // dim points first so highlighted ones draw on top
    const passes = hasSel ? [true, false] : [false]
    for (const dimPass of passes) {
      ctx.globalAlpha = dimPass ? 0.1 : cloud.x.length > 20_000 ? 0.55 : 0.75
      for (const i of order) {
        if (hasSel && dim(i) !== dimPass) continue
        if (piled?.[i]) continue
        const px = mm.px(cloud.x[i] as number)
        const py = mm.py(cloud.y[i] as number)
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue
        ctx.fillStyle = cloud.c || meta ? colourAt(i) : 'rgba(120,130,150,0.8)'
        ctx.fillRect(px - r, py - r, r * 2, r * 2)
      }
    }
    ctx.restore()
  }, [cloud, size, box, xr, yr, cRange, categorical, clusterSel, edge, meta])

  // ---- selection tools
  const [tool, setTool] = useState<Tool>('none')
  const [sel, setSel] = useState<Pt[] | null>(null)
  /** Shape the selection becomes: a rectangle selection makes a Rectangle gate. */
  const [selKind, setSelKind] = useState<'rect' | 'polygon'>('polygon')
  const selForm = useRef<HTMLFormElement>(null)
  const [draft, setDraft] = useState<Pt[]>([])
  const [hover, setHover] = useState<Pt | null>(null)
  const dragging = useRef<{ kind: 'lasso' | 'rect'; pts: Pt[] } | null>(null)
  const [live, setLive] = useState<Pt[] | null>(null)
  const [gateName, setGateName] = useState('')
  const [parent, setParent] = useState<string | null>(null)
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null)
  const group = doc.groups[doc.samples[refId]?.groupId ?? '']
  const popOpts = populationOptions(group)
  // A subsampled embedding has values only for the fitted events: gates on it go under an
  // "embedded subsample" parent so their % is relative to the events that were embedded.
  const emb = run.columns?.embedding ?? null
  const cov = run.result ? runCoverage(run.result) : null
  const onEmbedding = Boolean(emb && (emb.includes(xParam) || emb.includes(yParam)))
  const embeddedOnly = Boolean(onEmbedding && cov?.subsampled && !cov.propagated)
  const inputPop = sharedInputPopulation(run.step.request)
  // biome-ignore lint/correctness/useExhaustiveDependencies: default parent per run
  useEffect(() => {
    setParent(
      inputPop !== undefined && (inputPop === null || group?.gates[inputPop]) ? inputPop : null,
    )
  }, [runId])

  const local = (e: React.PointerEvent<SVGElement>): Pt => {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const inBox = (p: Pt): Pt => [
    Math.min(box.x + box.w, Math.max(box.x, p[0])),
    Math.min(box.y + box.h, Math.max(box.y, p[1])),
  ]
  const finish = (px: Pt[], kind: 'rect' | 'polygon' = 'polygon') => {
    if (px.length < 3) return
    const simp = kind === 'rect' ? px : simplifyPath(px, 1.5)
    if (simp.length < 3) return
    setSelKind(kind)
    setSel(simp.map((p) => m.toVal(p)))
    setDraft([])
    setLive(null)
    setCreated(null)
    setGateName(`Selection ${nextSelectionNumber(group?.gates)}`)
  }

  const onDown = (e: React.PointerEvent<SVGElement>) => {
    if (tool === 'none') return
    // no text selection from clicks and double-clicks on the plot
    e.preventDefault()
    ;(e.currentTarget as SVGElement).closest<HTMLElement>('[role="application"]')?.focus()
    // presses in the axis margins start at the nearest edge of the plot area
    const p = inBox(local(e))
    if (tool === 'polygon') {
      if (draft.length >= 3) {
        const first = m.toPx(draft[0] as Pt)
        if (Math.hypot(first[0] - p[0], first[1] - p[1]) < 8) {
          finish(draft.map((d) => m.toPx(d)))
          return
        }
      }
      setDraft((d) => [...d, m.toVal(p)])
      setSel(null)
      return
    }
    ;(e.currentTarget as SVGElement).setPointerCapture(e.pointerId)
    dragging.current = { kind: tool, pts: [p] }
    setSel(null)
    setLive([p])
  }
  const onMove = (e: React.PointerEvent<SVGElement>) => {
    const p = inBox(local(e))
    if (tool === 'polygon') setHover(p)
    const d = dragging.current
    if (!d) return
    if (d.kind === 'lasso') d.pts.push(p)
    else d.pts = [d.pts[0] as Pt, p]
    setLive([...d.pts])
  }
  const onUp = () => {
    const d = dragging.current
    dragging.current = null
    if (!d) return
    if (d.kind === 'rect') {
      const [a, b] = d.pts as [Pt, Pt?]
      if (!b || Math.abs(a[0] - b[0]) < 3 || Math.abs(a[1] - b[1]) < 3) return setLive(null)
      finish([a, [b[0], a[1]], b, [a[0], b[1]]], 'rect')
    } else finish(d.pts)
  }
  const cancel = () => {
    setDraft([])
    setLive(null)
    setSel(null)
    setHover(null)
    dragging.current = null
  }

  const inside = useMemo(() => {
    if (!sel || !cloud) return null
    let n = 0
    for (let i = 0; i < cloud.x.length; i++) {
      if (pointInPolygon([cloud.x[i] as number, cloud.y[i] as number], sel)) n++
    }
    return n
  }, [sel, cloud])

  const createGate = () => {
    if (!sel || !group) return
    const id = newId()
    const name = gateName.trim() || `Selection ${nextSelectionNumber(group.gates)}`
    const key = `embed-gate-${id}`
    let under = parent
    if (embeddedOnly && emb) {
      const existing = Object.values(group.gates).find((g) =>
        isEmbeddedGate(g, emb[0], parent, run.step.id),
      )
      if (existing) under = existing.id
      else {
        const eg = embeddedGate(newId(), run.step.name, emb[0], parent, run.step.id)
        dispatch({ type: 'addGate', groupId: group.id, gate: eg }, key)
        under = eg.id
      }
    }
    dispatch(
      {
        type: 'addGate',
        groupId: group.id,
        gate: {
          id,
          name,
          parent: under,
          dims: [xDim, yDim],
          shape:
            selKind === 'rect'
              ? {
                  kind: 'rect',
                  x: [Math.min(...sel.map((p) => p[0])), Math.max(...sel.map((p) => p[0]))],
                  y: [Math.min(...sel.map((p) => p[1])), Math.max(...sel.map((p) => p[1]))],
                }
              : { kind: 'polygon', points: sel.map(([a, b]) => [a, b]) },
          ...(run.step.columns.some((c) => c === xDim.param || c === yDim.param)
            ? { stepId: run.step.id }
            : {}),
        },
      },
      key,
    )
    setCreated({ id, name })
    setSel(null)
    setLive(null)
    setToast({ id: Date.now(), text: `Gate "${name}" created. Find it in the Gating view.` })
  }

  const showInGating = () => {
    if (!created) return
    setSelSample(refId)
    setSelPop(created.id)
    setSelGate(created.id)
    setView('gating')
  }

  const clusterIds = useMemo(() => {
    if (!cloud?.c || !categorical) return []
    const s = new Set<number>()
    for (const v of cloud.c) if (Number.isFinite(v)) s.add(Math.round(v))
    return [...s].sort((a, b) => a - b)
  }, [cloud, categorical])

  // this run's cluster names, or those of the run whose clusters colour the plot
  const ownNames = colourBy === run.columns?.cluster ? clusterNames : namesByColumn?.get(colourBy)

  const livePath = (pts: Pt[] | null, kind: 'lasso' | 'rect'): string => {
    if (!pts || pts.length === 0) return ''
    if (kind === 'rect' && pts.length === 2) {
      const [a, b] = pts as [Pt, Pt]
      return `M${a[0]},${a[1]}L${b[0]},${a[1]}L${b[0]},${b[1]}L${a[0]},${b[1]}Z`
    }
    return `M${pts.map((p) => p.join(',')).join('L')}`
  }

  // the gate form sits below the plot: bring it into view when a selection is made
  useEffect(() => {
    if (sel) selForm.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [sel])

  const selPx = sel?.map((p) => m.toPx(p))
  const draftPx = draft.map((p) => m.toPx(p))

  return (
    <section className="fs-an-embed" aria-label="Embedding plot">
      <div className="fs-an-toolbar">
        <fieldset className="fs-an-inline fs-an-plainset">
          <legend className="fs-sr">Selection tool</legend>
          {(
            [
              ['lasso', 'Lasso', Lasso],
              ['polygon', 'Polygon', Pentagon],
              ['rect', 'Rectangle', Square],
            ] as const
          ).map(([t, label, Icon]) => (
            <button
              key={t}
              type="button"
              className="fs-an-btn fs-an-btn-icon"
              aria-pressed={tool === t}
              title={`${label} selection`}
              onClick={() => {
                cancel()
                setTool(tool === t ? 'none' : t)
              }}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </fieldset>
        <div className="fs-an-field-inline">
          <span>X</span>
          <ParamSelect
            label="X axis"
            value={xParam}
            onChange={setX}
            params={params}
            derived={derived}
          />
        </div>
        <div className="fs-an-field-inline">
          <span>Y</span>
          <ParamSelect
            label="Y axis"
            value={yParam}
            onChange={setY}
            params={params}
            derived={derived}
          />
        </div>
        <label className="fs-an-field-inline">
          <span>Colour</span>
          <select
            className="fs-an-select"
            aria-label="Colour by"
            value={colourBy}
            onChange={(e) => setColourBy(e.target.value)}
          >
            <option value={NONE}>None</option>
            {params
              .filter((p) => clusterColumns.has(p.name))
              .map((p) => (
                <option key={p.name} value={p.name}>
                  {label(p.name)} (clusters)
                </option>
              ))}
            {params
              .filter((p) => !clusterColumns.has(p.name))
              .map((p) => (
                <option key={p.name} value={p.name}>
                  {label(p.name)}
                </option>
              ))}
            {sampleIds.length > 1 && (
              <optgroup label="Samples">
                <option value={BY_SAMPLE}>Sample</option>
                {tagKeys.map((k) => (
                  <option key={k} value={BY_TAG + k}>
                    {k}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        {sampleIds.length > 1 && (
          <label className="fs-an-field-inline">
            <span>Sample</span>
            <select
              className="fs-an-select"
              aria-label="Sample"
              value={sampleChoice}
              onChange={(e) => setSampleChoice(e.target.value)}
            >
              <option value="all">All samples</option>
              {sampleIds.map((id) => (
                <option key={id} value={id} title={doc.samples[id]?.name}>
                  {middleEllipsis(doc.samples[id]?.name ?? id, 32)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div
        className="fs-an-plotwrap"
        style={{ width: `min(100%, ${plotH}px)`, aspectRatio: '1 / 1' }}
        ref={wrap}
        role="application"
        aria-label={`Plot of ${xParam} versus ${yParam}`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard host for selection shortcuts on a drawing surface
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel()
          if (e.key === 'Enter' && tool === 'polygon') finish(draftPx)
        }}
      >
        <canvas
          ref={canvas}
          className="fs-an-canvas"
          style={{ width: size.w, height: size.h }}
          data-testid="embedding-canvas"
        />
        <svg
          className="fs-an-svg"
          width={size.w}
          height={size.h}
          role="img"
          aria-label={`${xParam} versus ${yParam}`}
        >
          <title>{`${xParam} versus ${yParam}`}</title>
          <rect x={box.x} y={box.y} width={box.w} height={box.h} className="fs-an-frame" />
          {xt
            .filter((t) => t.value >= xr[0] && t.value <= xr[1])
            .map((t) => (
              <g key={`x${t.value}`}>
                <line
                  x1={m.px(t.value)}
                  x2={m.px(t.value)}
                  y1={box.y + box.h}
                  y2={box.y + box.h + (t.major ? 5 : 3)}
                  className="fs-an-tick"
                />
                {t.major && (
                  <text
                    x={m.px(t.value)}
                    y={box.y + box.h + 17}
                    textAnchor="middle"
                    className="fs-an-ticklabel"
                  >
                    {t.label}
                  </text>
                )}
              </g>
            ))}
          {yt
            .filter((t) => t.value >= yr[0] && t.value <= yr[1])
            .map((t) => (
              <g key={`y${t.value}`}>
                <line
                  x1={box.x - (t.major ? 5 : 3)}
                  x2={box.x}
                  y1={m.py(t.value)}
                  y2={m.py(t.value)}
                  className="fs-an-tick"
                />
                {t.major && (
                  <text
                    x={box.x - 8}
                    y={m.py(t.value) + 3}
                    textAnchor="end"
                    className="fs-an-ticklabel"
                  >
                    {t.label}
                  </text>
                )}
              </g>
            ))}
          <text
            x={box.x + box.w / 2}
            y={size.h - 4}
            textAnchor="middle"
            className="fs-an-axislabel"
          >
            {label(xParam)}
          </text>
          <text
            transform={`translate(12 ${box.y + box.h / 2}) rotate(-90)`}
            textAnchor="middle"
            className="fs-an-axislabel"
          >
            {label(yParam)}
          </text>
          {cloud &&
            edge &&
            (
              [
                ['left', box.x, box.y, 4, box.h, 'X', 'low'],
                ['right', box.x + box.w - 4, box.y, 4, box.h, 'X', 'high'],
                ['bottom', box.x, box.y + box.h - 4, box.w, 4, 'Y', 'low'],
                ['top', box.x, box.y, box.w, 4, 'Y', 'high'],
              ] as const
            ).map(([side, x, y, w, h, axis, end]) => {
              const n = edge.piles[side]
              if (n <= 0) return null
              const tip = `${axis}: ${pileLabel(n, cloud.x.length, end)}`
              return (
                <rect
                  key={side}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  className="fs-an-pile"
                  data-testid={`offscale-${axis.toLowerCase()}-${end}`}
                  data-tip={tip}
                  aria-label={tip}
                >
                  <title>{tip}</title>
                </rect>
              )
            })}
          {selPx && (
            <polygon points={selPx.map((p) => p.join(',')).join(' ')} className="fs-an-sel" />
          )}
          {live && tool !== 'polygon' && (
            <path
              d={livePath(live, tool === 'rect' ? 'rect' : 'lasso')}
              className="fs-an-sel fs-an-sel-live"
            />
          )}
          {draftPx.length > 0 && (
            <g>
              <polyline
                points={[...draftPx, ...(hover ? [hover] : [])].map((p) => p.join(',')).join(' ')}
                className="fs-an-sel-line"
              />
              {draftPx.map((p, i) => (
                <circle
                  key={`d${p[0]}-${p[1]}`}
                  cx={p[0]}
                  cy={p[1]}
                  r={i === 0 ? 5 : 3}
                  className="fs-an-vertex"
                />
              ))}
            </g>
          )}
          {tool !== 'none' && (
            // biome-ignore lint/a11y/noStaticElementInteractions: pointer capture surface for selection
            <rect
              x={0}
              y={0}
              width={size.w}
              height={size.h}
              fill="transparent"
              className="fs-an-capture"
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onDoubleClick={(e) => {
                e.preventDefault()
                if (tool === 'polygon') finish(draftPx)
              }}
            />
          )}
        </svg>
        {busy && <div className="fs-an-loadbar" role="status" aria-label="Loading points" />}
        {error && (
          <p className="fs-an-error fs-an-overlay-msg" role="alert">
            {error}
          </p>
        )}
        {!busy && !error && cloud && cloud.x.length === 0 && (
          <p className="fs-hint fs-an-overlay-msg">No events with values for these parameters.</p>
        )}
      </div>
      <HeightGrip
        height={Math.round(Math.min(plotH, size.w))}
        onChange={setPlotH}
        label="Resize plot"
        style={{ width: `min(100%, ${plotH}px)` }}
      />

      <div className="fs-an-legend">
        {cloud && (
          <span className="fs-an-muted fs-num">
            {cloud.x.length.toLocaleString()} of {cloud.total.toLocaleString()} events shown
          </span>
        )}
        {cDim && !categorical && cloud?.c && (
          <span
            className="fs-an-colourscale"
            title={`${label(colourBy)} colour scale (data units)`}
            data-testid="colour-legend"
          >
            <span className="fs-an-colourscale-name">{label(colourBy)}</span>
            <span className="fs-an-colourscale-bar">
              <span className="fs-an-gradbar" />
              {colourTicks.map((t) => (
                <span
                  key={t.value}
                  className="fs-an-colourscale-tick fs-num"
                  style={{ left: `${t.pos * 100}%` }}
                >
                  {t.label}
                </span>
              ))}
            </span>
          </span>
        )}
        {meta && (
          <ul
            className="fs-an-swatches"
            aria-label={colourBy === BY_SAMPLE ? 'Samples' : colourBy.slice(BY_TAG.length)}
            data-testid="tag-legend"
          >
            {meta.levels.map((v, i) => (
              <li key={v} className="fs-an-swatch fs-an-swatch-static" title={v}>
                <span className="fs-an-dot" style={{ background: categoricalColor(i) }} />
                {middleEllipsis(v, 28)}
              </li>
            ))}
          </ul>
        )}
        {categorical && (
          <ul className="fs-an-swatches" aria-label="Clusters">
            {clusterIds.map((id) => (
              <li key={id}>
                <button
                  type="button"
                  className="fs-an-swatch"
                  aria-pressed={clusterSel === id}
                  title={ownNames?.get(id)}
                  onClick={() => setClusterSel(clusterSel === id ? null : id)}
                >
                  <span className="fs-an-dot" style={{ background: categoricalColor(id - 1) }} />
                  {id}
                  {ownNames?.get(id) && (
                    <span className="fs-an-muted" data-testid="swatch-name">
                      {clip(ownNames.get(id) ?? '', 18)}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {tool !== 'none' && !sel && embeddedOnly && cov && (
        <p className="fs-hint" data-testid="embedded-hint">
          {`Gates on this embedding are computed on the embedded subsample (${cov.used.toLocaleString()} of ${cov.total.toLocaleString()} events).`}
        </p>
      )}
      {tool !== 'none' && !sel && (
        <p className="fs-hint">
          {tool === 'lasso' && 'Drag on the plot to draw a free-hand outline.'}
          {tool === 'rect' && 'Drag on the plot to draw a rectangle.'}
          {tool === 'polygon' &&
            'Click to add corners. Click the first corner, double-click or press Enter to close. Esc cancels.'}
        </p>
      )}

      {sel && (
        <form
          ref={selForm}
          className="fs-an-selbar"
          aria-label="Create gate from selection"
          onSubmit={(e) => {
            e.preventDefault()
            createGate()
          }}
        >
          <strong>
            {inside?.toLocaleString() ?? '0'} of {cloud?.x.length.toLocaleString()} shown events
            inside
          </strong>
          <label className="fs-an-field-inline">
            <span>Name</span>
            <input
              className="fs-an-input"
              aria-label="Gate name"
              value={gateName}
              onChange={(e) => setGateName(e.target.value)}
            />
          </label>
          {embeddedOnly ? (
            <span className="fs-an-field-inline">
              <span>Inside</span>
              <output aria-label="Parent population" className="fs-an-fixedparent">
                {`${run.step.name} · ${EMBEDDED_SUFFIX}`}
              </output>
            </span>
          ) : (
            <label className="fs-an-field-inline">
              <span>Inside</span>
              <select
                className="fs-an-select"
                aria-label="Parent population"
                value={parent ?? ''}
                onChange={(e) => setParent(e.target.value || null)}
              >
                {popOpts.map((o) => (
                  <option key={o.id ?? 'all'} value={o.id ?? ''}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="submit" className="fs-an-btn fs-an-btn-primary">
            Create gate
          </button>
          {embeddedOnly && cov && (
            <p className="fs-hint fs-an-embed-note" data-testid="embedded-note">
              {`Only ${cov.used.toLocaleString()} of ${cov.total.toLocaleString()} events were embedded. The gate goes under "${run.step.name} · ${EMBEDDED_SUFFIX}", so its % is relative to the embedded events.`}
            </p>
          )}
          <button
            type="button"
            className="fs-an-iconbtn"
            aria-label="Discard selection"
            onClick={cancel}
          >
            <X size={14} />
          </button>
        </form>
      )}
      {created && (
        <p className="fs-an-ok" role="status">
          Gate "{created.name}" added to {group?.name ?? 'the group'}.{' '}
          <button type="button" className="fs-an-link" onClick={showInGating}>
            Show in Gating
          </button>
        </p>
      )}
    </section>
  )
}

function ParamSelect({
  label,
  value,
  onChange,
  params,
  derived,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  params: { name: string; stain: string | null }[]
  derived: Set<string>
}) {
  const own = params.filter((p) => derived.has(p.name))
  const rest = params.filter((p) => !derived.has(p.name))
  return (
    <select
      className="fs-an-select"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {own.length > 0 && (
        <optgroup label="Analysis results">
          {own.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="Parameters">
        {rest.map((p) => (
          <option key={p.name} value={p.name}>
            {p.stain && p.stain !== p.name ? `${p.name} · ${p.stain}` : p.name}
          </option>
        ))}
      </optgroup>
    </select>
  )
}

function fmt(v: number): string {
  if (v === 0) return '0'
  const a = Math.abs(v)
  if (a >= 10_000 || a < 0.01) return v.toExponential(0).replace('e+', 'e')
  return Number(v.toPrecision(3)).toString()
}

function nextSelectionNumber(gates: Record<string, { name: string }> | undefined): number {
  const names = new Set(Object.values(gates ?? {}).map((g) => g.name))
  for (let i = 1; i < 10_000; i++) if (!names.has(`Selection ${i}`)) return i
  return Date.now()
}
