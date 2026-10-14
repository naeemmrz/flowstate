import type { Engine } from '@flowstate/engine'
import {
  type Grid,
  gateColor,
  gridFromPoints,
  magneticPolygon,
  QUAD_NAMES,
  quadShapes,
  scaleShape,
} from '@flowstate/plot-engine'
import type { Dim, ParamInfo, Shape, TransformSpec } from '@flowstate/schemas'
import {
  descendants,
  type GateDoc,
  type GroupDoc,
  gatesForSample,
  newId,
  type PlotView,
  populationPath,
  type SampleDoc,
  toEngineGates,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useSetAtom, useStore } from 'jotai'
import { Copy, Hexagon, Maximize, Minimize, Pencil, Trash2, Undo2, Users } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { commands } from '../../commands/registry'
import { useGateCounts, useRuntime } from '../../runtime'
import {
  selectedGateAtom,
  selectedPopAtom,
  selectedSampleAtom,
  toastAtom,
  viewAtom,
} from '../../shell/atoms'
import { useEngine } from '../../shell/EngineProvider'
import { AxisControl } from './AxisControl'
import {
  axisPickerAtom,
  dotSizeAtom,
  editForSampleAtom,
  type GateTool,
  MULTI_ROOT,
  maxPointsAtom,
  multiPopsAtom,
  renamingGateAtom,
  toolAtom,
} from './atoms'
import { ContextMenu, type MenuEntry } from './ContextMenu'
import { axisIndexOf, reexpressShape } from './convert'
import { GateLayer } from './GateLayer'
import {
  chainGates,
  defaultView,
  fittedRange,
  gatesOnPlot,
  nextGateName,
  popKey,
  resolveView,
  sameDim,
  sameTransform,
} from './lib'
import { MultiPlots } from './MultiPlots'
import { PlotSurface } from './PlotSurface'
import { PopulationTree } from './PopulationTree'
import { StatsStrip } from './StatsStrip'
import { Toolbar } from './Toolbar'
import { axesKeyOf, HIST_AXIS, type PlotKindLite, useAxis, usePlotData } from './usePlotData'
import './gating.css'
import { confirmDelete } from '../../shell/settings'

/** Zoom factor of one zoom step (buttons and keyboard). */
const ZOOM_STEP = 1.25

export function GatingView() {
  const engine = useEngine()
  const doc = useWorkspace((s) => s.doc)
  const [selSample, setSelSample] = useAtom(selectedSampleAtom)
  const setAppView = useSetAtom(viewAtom)
  const sampleId = selSample && doc.samples[selSample] ? selSample : (doc.sampleOrder[0] ?? null)

  useEffect(() => {
    if (sampleId !== selSample) setSelSample(sampleId)
  }, [sampleId, selSample, setSelSample])

  if (doc.sampleOrder.length === 0) {
    return (
      <div className="fs-empty fs-g-empty">
        <h2>No samples yet</h2>
        <p>Import FCS files in the Workspace, then come back here to gate them.</p>
        <button type="button" className="fs-g-primary" onClick={() => setAppView('workspace')}>
          Go to Workspace
        </button>
      </div>
    )
  }
  const sample = sampleId ? doc.samples[sampleId] : undefined
  if (!sample) return null
  if (!engine) {
    return (
      <div className="fs-empty">
        <h2>Starting the engine…</h2>
      </div>
    )
  }
  return <GatingBody key={sample.groupId} engine={engine} sample={sample} />
}

const GROW = 1.08

const clampBins = (n: number) => Math.min(512, Math.max(96, Math.round(n / 32) * 32))

function GatingBody({ engine, sample }: { engine: Engine; sample: SampleDoc }) {
  const store = useStore()
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const setToast = useSetAtom(toastAtom)
  const setSelSample = useSetAtom(selectedSampleAtom)
  const [selPop, setSelPop] = useAtom(selectedPopAtom)
  const [selGate, setSelGate] = useAtom(selectedGateAtom)
  const [tool, setTool] = useAtom(toolAtom)
  const [editSample, setEditSample] = useAtom(editForSampleAtom)
  const [renaming, setRenaming] = useAtom(renamingGateAtom)
  const setAxisPicker = useSetAtom(axisPickerAtom)
  const [maxPoints, setMaxPoints] = useAtom(maxPointsAtom)
  const [dotSize, setDotSize] = useAtom(dotSizeAtom)
  const [multiRaw, setMulti] = useAtom(multiPopsAtom)
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)

  const group = doc.groups[sample.groupId] as GroupDoc
  const engineId = useRuntime((s) => s.engineIds[sample.id])
  const status = useRuntime((s) => s.status[sample.id])
  const runtimeError = useRuntime((s) => s.errors[sample.id])
  const compVersion = useRuntime((s) => s.compVersion[sample.id] ?? 0)
  const counts = useGateCounts(sample.id)

  const allGates = useMemo(() => gatesForSample(doc, sample.id), [doc, sample.id])
  const engineGates = useMemo(() => toEngineGates(allGates), [allGates])
  const tailored = useMemo(
    () => new Set(Object.keys(group.tailored[sample.id] ?? {})),
    [group.tailored, sample.id],
  )

  const pop = selPop && group.gates[selPop] ? selPop : null
  // Multi-population grid: ids that still exist; fewer than two means the single large plot.
  const multi = useMemo(
    () => multiRaw.filter((id) => id === MULTI_ROOT || group.gates[id]),
    [multiRaw, group.gates],
  )
  const multiOn = multi.length > 1
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear once when the body (group) mounts
  useEffect(() => setMulti([]), [])
  const onMulti = (ids: string[], clicked?: string) => {
    setMulti(ids)
    if (ids.length < 2) return
    // The plot of the population just clicked becomes the active one.
    const to = clicked && ids.includes(clicked) ? clicked : (ids[ids.length - 1] ?? MULTI_ROOT)
    setSelPop(to === MULTI_ROOT ? null : to)
    setSelGate(null)
  }
  const view = useMemo(() => resolveView(doc, sample, group, pop), [doc, sample, group, pop])
  const isHist = view.kind === 'histogram' || view.y === null
  const yDim: Dim = view.y ?? defaultView(doc, sample, pop).y ?? view.x

  const paramRange = (name: string) => sample.params.find((p) => p.name === name)?.range ?? 262144
  /** Linear axes whose data sit in a small part of the nominal range open fitted to the data instead. */
  const fitted = (d: Dim) => fittedRange(sample, d)
  const xAxis = useAxis(engine, view.x, paramRange(view.x.param), view.xRange ?? fitted(view.x))
  const yAxisReal = useAxis(
    engine,
    isHist ? null : yDim,
    paramRange(yDim.param),
    view.yRange ?? fitted(yDim),
  )
  const yAxis = isHist ? HIST_AXIS : yAxisReal

  const [box, setBox] = useState({ w: 480, h: 360 })
  const onBox = useCallback(
    (b: { w: number; h: number }) =>
      setBox((o) => (o.w === b.w && o.h === b.h ? o : { w: b.w, h: b.h })),
    [],
  )
  const bins: [number, number] = [clampBins(box.w / 2), clampBins(box.h / 2)]

  const chain = useMemo(() => chainGates(engineGates, pop), [engineGates, pop])
  const ready = !!engineId && !!xAxis && !!yAxis
  const plotKind: PlotKindLite = isHist ? 'histogram' : view.kind
  const { data, busy, error } = usePlotData(
    ready && engineId && xAxis && yAxis
      ? {
          engine,
          engineId,
          x: view.x,
          y: isHist ? null : yDim,
          kind: plotKind,
          xr: xAxis.range,
          yr: yAxis.range,
          gates: chain,
          population: pop,
          compVersion,
          bins,
          maxPoints,
        }
      : null,
  )

  const shownGates = useMemo(
    () => gatesOnPlot(allGates, pop, { ...view, y: isHist ? null : yDim }),
    [allGates, pop, view, isHist, yDim],
  )

  // Keep latest values reachable from long-lived handlers (registered commands, async conversions).
  const S = useRef({
    view,
    pop,
    group,
    sample,
    doc,
    selGate,
    isHist,
    yDim,
    tool,
    bounds: { xAxis, yAxis },
  })
  S.current = {
    view,
    pop,
    group,
    sample,
    doc,
    selGate,
    isHist,
    yDim,
    tool,
    bounds: { xAxis, yAxis },
  }

  const setView = useCallback(
    (v: PlotView, key = popKey(S.current.pop)) =>
      dispatch({ type: 'setView', groupId: S.current.group.id, popKey: key, view: v }),
    [dispatch],
  )

  // ---------- selection ----------
  const selectRoot = () => {
    setSelPop(null)
    setSelGate(null)
  }
  const selectGate = (id: string) => {
    const g = group.gates[id]
    if (!g) return
    setSelGate(id)
    // Reveal the gate on the plot it was drawn on (its parent's), switching axes when needed.
    setSelPop(g.parent)
    const pv = resolveView(doc, sample, group, g.parent)
    const [d0, d1] = g.dims
    if (!d0) return
    const one = g.shape.kind === 'range'
    const matches = one ? sameDim(d0, pv.x) : sameDim(d0, pv.x) && sameDim(d1, pv.y ?? undefined)
    if (!matches) {
      setView(
        {
          ...pv,
          x: d0,
          y: d1 ?? pv.y,
          kind: one ? 'histogram' : pv.kind === 'histogram' ? 'density' : pv.kind,
          xRange: null,
          yRange: null,
        },
        popKey(g.parent),
      )
    }
  }
  const drill = (id: string) => {
    setSelPop(id)
    setSelGate(null)
  }

  // ---------- gate creation / editing ----------
  const ensureView = (): { popKey: string; view: PlotView } => ({
    popKey: popKey(pop),
    view: { ...view, y: view.y ?? yDim },
  })
  const finishCreate = (id: string, sticky: boolean) => {
    setSelGate(id)
    if (!sticky) setTool('select')
  }
  const createGate = (shape: Shape, sticky: boolean) => {
    const dims = shape.kind === 'range' ? [view.x] : [view.x, yDim]
    const id = newId()
    const gate: GateDoc = {
      id,
      name: nextGateName(group.gates),
      parent: pop,
      dims,
      shape,
      color: gateColor(Object.keys(group.gates).length),
    }
    dispatch({ type: 'addGate', groupId: group.id, gate, view: ensureView() })
    finishCreate(id, sticky)
    setRenaming(id)
  }
  const createQuad = (x: number, y: number, sticky: boolean) => {
    const quadId = newId()
    const color = gateColor(Object.keys(group.gates).length)
    const gates: GateDoc[] = quadShapes(x, y).map((shape, i) => ({
      id: newId(),
      name: QUAD_NAMES[i] ?? `Q${i + 1}`,
      parent: pop,
      dims: [view.x, yDim],
      shape,
      color,
      quadId,
    }))
    dispatch({ type: 'addGates', groupId: group.id, gates })
    const v = ensureView()
    dispatch({ type: 'setView', groupId: group.id, popKey: v.popKey, view: v.view })
    finishCreate(gates[0]?.id ?? '', sticky)
  }
  const editGates = (updates: { id: string; shape: Shape }[], key: string) => {
    for (const u of updates) {
      if (editSample) {
        dispatch(
          {
            type: 'tailorGate',
            groupId: group.id,
            sampleId: sample.id,
            gateId: u.id,
            shape: u.shape,
          },
          key,
        )
      } else {
        dispatch(
          { type: 'updateGate', groupId: group.id, gateId: u.id, patch: { shape: u.shape } },
          key,
        )
      }
    }
  }
  const renameGate = (id: string, name: string | null) => {
    if (store.get(renamingGateAtom) !== id) return
    setRenaming(null)
    const clean = name?.trim()
    const g = group.gates[id]
    if (clean && g && clean !== g.name) {
      dispatch({ type: 'updateGate', groupId: group.id, gateId: id, patch: { name: clean } })
    }
  }
  const deleteGate = (id: string) => {
    const g = group.gates[id]
    if (!g || !confirmDelete(`gate "${g.name}"`)) return
    const gone = new Set([id, ...descendants(group.gates, id)])
    dispatch({ type: 'removeGate', groupId: group.id, gateId: id })
    if (selGate && gone.has(selGate)) setSelGate(null)
    if (selPop && gone.has(selPop)) setSelPop(g.parent)
  }

  /** Rectangle, polygon, ellipse and range gates can be grown / shrunk; quadrants and booleans cannot. */
  const resizable = (g: GateDoc | undefined): g is GateDoc =>
    !!g && !g.quadId && ['rect', 'polygon', 'ellipse', 'range'].includes(g.shape.kind)
  const effectiveShape = (id: string): Shape | undefined => allGates.find((g) => g.id === id)?.shape
  const scaleGate = (id: string, factor: number) => {
    const shape = effectiveShape(id)
    const next = shape && scaleShape(shape, factor)
    if (next) editGates([{ id, shape: next }], `scale-${id}-${Date.now()}`)
  }
  const duplicateGate = (id: string) => {
    const g = group.gates[id]
    const shape = effectiveShape(id)
    if (!g || !shape) return
    const nid = newId()
    dispatch({
      type: 'addGate',
      groupId: group.id,
      gate: {
        ...g,
        id: nid,
        name: `${g.name} copy`,
        shape,
        color: gateColor(Object.keys(group.gates).length),
      },
    })
    setSelGate(nid)
  }

  /** Grid the magnetic tool snaps against: the density raster, or a binning of the drawn events. */
  const magnetGrid = useMemo((): Grid | null => {
    if (!data || !xAxis || !yAxis || isHist) return null
    if (
      data.axesKey !==
      axesKeyOf({ x: view.x, y: yDim, kind: plotKind, xr: xAxis.range, yr: yAxis.range })
    )
      return null
    if (data.hist2d)
      return {
        data: data.hist2d.data,
        nx: data.hist2d.nx,
        ny: data.hist2d.ny,
        xr: xAxis.range,
        yr: yAxis.range,
      }
    return data.points ? gridFromPoints(data.points, xAxis.range, yAxis.range, 160, 160) : null
  }, [data, xAxis, yAxis, isHist, view.x, yDim, plotKind])
  const magnetic = useCallback(
    (at: [number, number]) => (magnetGrid ? magneticPolygon(magnetGrid, at) : null),
    [magnetGrid],
  )

  const menuItems = (id: string): MenuEntry[] => {
    const g = group.gates[id]
    if (!g) return []
    const eff = effectiveShape(id)
    const canPoly =
      !g.quadId &&
      eff?.kind === 'rect' &&
      eff.x.every((v) => v !== null) &&
      eff.y.every((v) => v !== null)
    const isTailored = tailored.has(id)
    return [
      {
        label: 'Rename',
        hint: 'Rename this population (F2)',
        icon: <Pencil size={13} />,
        onSelect: () => setRenaming(id),
      },
      {
        label: 'Duplicate',
        hint: 'Copy this gate next to the original',
        icon: <Copy size={13} />,
        onSelect: () => duplicateGate(id),
      },
      ...(canPoly
        ? [
            {
              label: 'Convert to polygon',
              hint: 'Keep the same area but make every corner draggable',
              icon: <Hexagon size={13} />,
              onSelect: () =>
                dispatch({ type: 'convertGateToPolygon', groupId: group.id, gateId: id }),
            },
          ]
        : []),
      ...(resizable(g)
        ? [
            {
              label: 'Grow',
              hint: 'Enlarge the gate around its centre',
              icon: <Maximize size={13} />,
              onSelect: () => scaleGate(id, GROW),
            },
            {
              label: 'Shrink',
              hint: 'Shrink the gate around its centre',
              icon: <Minimize size={13} />,
              onSelect: () => scaleGate(id, 1 / GROW),
            },
          ]
        : []),
      null,
      isTailored
        ? {
            label: 'Apply group gate to this sample',
            hint: 'Discard this sample’s own version of the gate',
            icon: <Undo2 size={13} />,
            onSelect: () =>
              dispatch({
                type: 'tailorGate',
                groupId: group.id,
                sampleId: sample.id,
                gateId: id,
                shape: null,
              }),
          }
        : {
            label: 'Edit for this sample only',
            hint: 'Further edits change only this sample',
            icon: <Users size={13} />,
            onSelect: () => setEditSample(true),
          },
      null,
      {
        label: 'Delete',
        hint: 'Delete this gate and everything inside it',
        icon: <Trash2 size={13} />,
        danger: true,
        onSelect: () => deleteGate(id),
      },
    ]
  }

  // ---------- axes ----------
  const setAxisParam = (axis: 'x' | 'y', name: string) => {
    const dim: Dim = { param: name, transform: transformFor(doc, sample.id, name) }
    setView(
      axis === 'x'
        ? { ...view, y: view.y ?? yDim, x: dim, xRange: null }
        : { ...view, y: dim, yRange: null },
    )
  }
  const queue = useRef<Promise<void>>(Promise.resolve())
  const applyTransform = (axis: 'x' | 'y', next: TransformSpec, asDefault: boolean) => {
    queue.current = queue.current.then(async () => {
      const s = S.current
      const dim = axis === 'x' ? s.view.x : s.yDim
      if (sameTransform(dim.transform, next)) {
        if (asDefault) dispatch({ type: 'setTransformDefault', param: dim.param, spec: next })
        return
      }
      const key = `tf-${popKey(s.pop)}-${axis}-${Math.floor(Date.now() / 4000)}`
      try {
        const targets = Object.values(s.group.gates).filter(
          (g) =>
            g.parent === s.pop &&
            g.shape.kind !== 'boolean' &&
            axisIndexOf(g.dims, dim.param, dim.transform) !== null,
        )
        const updates: {
          g: GateDoc
          shape: Shape
          dims: Dim[]
          tailored: Record<string, Shape>
        }[] = []
        for (const g of targets) {
          const ai = axisIndexOf(g.dims, dim.param, dim.transform) as 0 | 1
          const shape = await reexpressShape(engine, g.shape, ai, dim.transform, next)
          const tail: Record<string, Shape> = {}
          for (const [sid, overrides] of Object.entries(s.group.tailored)) {
            const o = overrides[g.id]
            if (o) tail[sid] = await reexpressShape(engine, o, ai, dim.transform, next)
          }
          const dims = g.dims.map((d, i) => (i === ai ? { ...d, transform: next } : d))
          updates.push({ g, shape, dims, tailored: tail })
        }
        for (const u of updates) {
          dispatch(
            {
              type: 'updateGate',
              groupId: s.group.id,
              gateId: u.g.id,
              patch: { shape: u.shape, dims: u.dims },
            },
            key,
          )
          for (const [sid, shape] of Object.entries(u.tailored)) {
            dispatch(
              { type: 'tailorGate', groupId: s.group.id, sampleId: sid, gateId: u.g.id, shape },
              key,
            )
          }
        }
        const nd: Dim = { ...dim, transform: next }
        const v = S.current.view
        setView(
          axis === 'x'
            ? { ...v, y: v.y ?? S.current.yDim, x: nd, xRange: null }
            : { ...v, y: nd, yRange: null },
        )
        if (asDefault) dispatch({ type: 'setTransformDefault', param: dim.param, spec: next })
      } catch (e) {
        setToast({ id: Date.now(), text: e instanceof Error ? e.message : String(e) })
      }
    })
  }

  const fitAxes = useCallback(async () => {
    const s = S.current
    const range = async (d: Dim): Promise<[number, number] | null> => {
      const info = s.sample.params.find((p) => p.name === d.param) as ParamInfo | undefined
      if (!info) return null
      const [lo, hi] = await engine.convert(d.transform, [info.p01, info.p99], false)
      if (
        lo === undefined ||
        hi === undefined ||
        !Number.isFinite(lo) ||
        !Number.isFinite(hi) ||
        hi <= lo
      )
        return null
      const pad = (hi - lo) * 0.1
      return [lo - pad, hi + pad]
    }
    const xr = await range(s.view.x)
    const yr = s.isHist ? null : await range(s.yDim)
    setView({ ...s.view, y: s.view.y ?? s.yDim, xRange: xr, yRange: yr ?? s.view.yRange })
  }, [engine, setView])

  // ---------- zoom ----------
  /**
   * Zoom the plot's axes by `factor` (>1 zooms in) around a point given as fractions of the plot
   * (y = 0 at the bottom; default the centre). 'reset' returns to the default ranges. Repeated
   * zoom steps coalesce into one undo entry.
   */
  const zoom = useCallback(
    (how: number | 'reset', at?: { fx: number; fy: number }) => {
      const s = S.current
      const { xAxis: xa, yAxis: ya } = s.bounds
      if (!xa || !ya) return
      const y = s.isHist ? s.view.y : (s.view.y ?? s.yDim)
      const put = (xRange: [number, number] | null, yRange: [number, number] | null) =>
        dispatch(
          {
            type: 'setView',
            groupId: s.group.id,
            popKey: popKey(s.pop),
            view: { ...s.view, y, xRange, yRange },
          },
          'gating-zoom',
        )
      if (how === 'reset') return put(null, s.isHist ? s.view.yRange : null)
      const f = Math.min(8, Math.max(1 / 8, how))
      const around = (r: [number, number], t: number): [number, number] => {
        const c = r[0] + t * (r[1] - r[0])
        return [c - (c - r[0]) / f, c + (r[1] - c) / f]
      }
      put(
        around(xa.range, at?.fx ?? 0.5),
        s.isHist ? s.view.yRange : around(ya.range, at?.fy ?? 0.5),
      )
    },
    [dispatch],
  )
  const onZoom = useCallback(
    (dir: 'in' | 'out' | 'reset') =>
      zoom(dir === 'reset' ? 'reset' : dir === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP),
    [zoom],
  )
  // Ctrl/Cmd +/-/0 zoom the active plot instead of the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const dir =
        e.key === '=' || e.key === '+'
          ? 'in'
          : e.key === '-' || e.key === '_'
            ? 'out'
            : e.key === '0'
              ? 'reset'
              : null
      if (!dir) return
      e.preventDefault()
      const t = e.target as HTMLElement | null
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return
      onZoom(dir)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onZoom])
  // Ctrl/Cmd + wheel (and trackpad pinch) over a plot zooms around the pointer.
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const el = mainEl
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      const fig = (e.target as Element | null)?.closest('.fs-g-plot')
      if (!fig) return
      e.preventDefault()
      const cell = fig.closest('.fs-g-cell')
      if (cell && !cell.hasAttribute('data-active')) return
      const r = fig.querySelector('canvas')?.getBoundingClientRect()
      const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
      const at =
        r && r.width > 0 && r.height > 0
          ? {
              fx: clamp01((e.clientX - r.left) / r.width),
              fy: clamp01(1 - (e.clientY - r.top) / r.height),
            }
          : undefined
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      zoom(Math.exp(-dy * 0.0025), at)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [mainEl, zoom])

  const setKind = (k: PlotKindLite) => setView({ ...view, y: view.y ?? yDim, kind: k })

  // ---------- samples ----------
  const flip = useCallback(
    (delta: number) => {
      const order = S.current.doc.sampleOrder
      const i = order.indexOf(S.current.sample.id)
      const nid = order[i + delta]
      if (!nid) return
      const ns = S.current.doc.samples[nid]
      if (!ns) return
      setSelSample(nid)
      if (ns.groupId !== S.current.sample.groupId) {
        setSelPop(null)
        setSelGate(null)
      }
    },
    [setSelSample, setSelPop, setSelGate],
  )

  // ---------- commands & shortcuts ----------
  useEffect(() => {
    const tools: [GateTool, string, string][] = [
      ['select', 'Select and edit gates', 'v'],
      ['rect', 'Rectangle gate tool', 'r'],
      ['polygon', 'Polygon gate tool', 'p'],
      ['ellipse', 'Ellipse gate tool', 'e'],
      ['quadrant', 'Quadrant gate tool', 'q'],
      ['range', 'Range gate tool', 'g'],
      ['magnetic', 'Magnetic gate tool', 'm'],
    ]
    return commands.registerAll([
      ...tools.map(([t, title, key]) => ({
        id: `gating.tool.${t}`,
        title,
        group: 'Gating' as const,
        shortcut: key,
        run: () => {
          setTool(t)
        },
      })),
      {
        id: 'gating.axis.x',
        title: 'Change X axis parameter',
        group: 'Gating',
        shortcut: 'x',
        run: () => {
          setAxisPicker('x')
        },
      },
      {
        id: 'gating.axis.y',
        title: 'Change Y axis parameter',
        group: 'Gating',
        shortcut: 'y',
        run: () => {
          setAxisPicker('y')
        },
      },
      {
        id: 'gating.fit',
        title: 'Fit axes to data',
        group: 'Gating',
        shortcut: 'f',
        run: () => void fitAxes(),
      },
      {
        id: 'gating.sample.prev',
        title: 'Previous sample',
        group: 'Gating',
        shortcut: 'mod+[',
        run: () => flip(-1),
      },
      {
        id: 'gating.sample.next',
        title: 'Next sample',
        group: 'Gating',
        shortcut: 'mod+]',
        run: () => flip(1),
      },
      {
        id: 'gating.delete',
        title: 'Delete selected gate',
        group: 'Gating',
        shortcut: 'delete',
        when: () => !!S.current.selGate,
        run: () => {
          if (S.current.selGate) deleteRef.current(S.current.selGate)
        },
      },
      {
        id: 'gating.delete.bs',
        title: 'Delete selected gate (Backspace)',
        group: 'Gating',
        shortcut: 'backspace',
        when: () => !!S.current.selGate,
        run: () => {
          if (S.current.selGate) deleteRef.current(S.current.selGate)
        },
      },
      {
        id: 'gating.rename',
        title: 'Rename selected gate',
        group: 'Gating',
        shortcut: 'f2',
        when: () => !!S.current.selGate,
        run: () => {
          setRenaming(S.current.selGate)
        },
      },
    ])
  }, [setTool, setAxisPicker, fitAxes, flip, setRenaming])
  const deleteRef = useRef(deleteGate)
  deleteRef.current = deleteGate

  // ---------- derived display values ----------
  const statPop = selGate && group.gates[selGate] ? selGate : pop
  const statGate = statPop ? group.gates[statPop] : undefined
  const total = counts.data?.total ?? sample.nEvents
  const countOf = (id: string | null) => (id ? counts.data?.counts[id] : counts.data?.total)
  const parentOfStat = statGate?.parent ?? null
  const statChain = useMemo(() => chainGates(engineGates, statPop), [engineGates, statPop])
  const path = statPop ? populationPath(group.gates, statPop) : 'All events'
  const sampleIdx = doc.sampleOrder.indexOf(sample.id)
  const params = sample.params

  if (status === 'missing' || status === 'error') {
    return (
      <div className="fs-empty">
        <h2>{sample.name}</h2>
        <p className="fs-g-error">{runtimeError ?? 'This sample could not be loaded.'}</p>
      </div>
    )
  }

  return (
    <div className="fs-g-root">
      <aside className="fs-g-side" aria-label="Samples and populations">
        <div className="fs-panel-header">Samples</div>
        <ul className="fs-g-samples" aria-label="Samples">
          {doc.sampleOrder.map((id) => {
            const s = doc.samples[id]
            if (!s) return null
            return (
              <li key={id}>
                <button
                  type="button"
                  className="fs-g-samplebtn"
                  aria-current={id === sample.id ? 'true' : undefined}
                  onClick={() => {
                    if (id === sample.id) return
                    setSelSample(id)
                    if (s.groupId !== sample.groupId) {
                      setSelPop(null)
                      setSelGate(null)
                    }
                  }}
                >
                  <span className="fs-g-rowname">{s.name}</span>
                  <span className="fs-g-dim fs-num">{s.nEvents.toLocaleString()}</span>
                </button>
              </li>
            )
          })}
        </ul>
        <div className="fs-panel-header">Populations</div>
        <PopulationTree
          gates={allGates}
          counts={counts.data?.counts}
          total={counts.data?.total}
          tailored={tailored}
          selectedGate={selGate}
          viewing={pop}
          multi={multi}
          onMulti={onMulti}
          pending={counts.pending}
          onSelectRoot={selectRoot}
          onSelectGate={selectGate}
          onDrill={drill}
          onRename={(id, name) => {
            const clean = name.trim()
            const g = group.gates[id]
            if (clean && g && clean !== g.name)
              dispatch({
                type: 'updateGate',
                groupId: group.id,
                gateId: id,
                patch: { name: clean },
              })
          }}
          onDelete={deleteGate}
          onContextMenu={(id, x, y) => setMenu({ id, x, y })}
        />
        {counts.error && <p className="fs-g-error fs-g-sideerr">{counts.error}</p>}
      </aside>
      <section className="fs-g-main" ref={setMainEl}>
        <Toolbar
          tool={tool}
          onTool={setTool}
          kind={plotKind}
          onKind={setKind}
          editForSample={editSample}
          onEditForSample={setEditSample}
          onFit={() => void fitAxes()}
          onZoom={onZoom}
          onPrev={() => flip(-1)}
          onNext={() => flip(1)}
          sampleName={sample.name}
          sampleIndex={sampleIdx}
          sampleCount={doc.sampleOrder.length}
          disabled={!ready}
          canResize={resizable(selGate ? group.gates[selGate] : undefined)}
          onGrow={() => selGate && scaleGate(selGate, GROW)}
          onShrink={() => selGate && scaleGate(selGate, 1 / GROW)}
          maxPoints={maxPoints}
          onMaxPoints={setMaxPoints}
          shown={data?.points ? data.points.length / 2 : null}
          populationTotal={data ? data.total : null}
          dotSize={dotSize}
          onDotSize={setDotSize}
        />
        {multiOn && engineId ? (
          <MultiPlots
            pops={multi.map((id) => (id === MULTI_ROOT ? null : id))}
            shared={{
              engine,
              engineId,
              sample,
              group,
              compVersion,
              allGates,
              engineGates,
              tailored,
              counts: counts.data?.counts,
              total: counts.data?.total,
              maxPoints,
              dotSize,
              tool,
              selectedGate: selGate,
              renamingGate: renaming,
              activePop: pop,
              seedPop: multi[0] === MULTI_ROOT ? null : (multi[0] ?? null),
              handlers: {
                onSelect: (id) => setSelGate(id),
                onDrill: drill,
                onCreate: createGate,
                onCreateQuad: createQuad,
                onEdit: editGates,
                onStartRename: (id) => setRenaming(id),
                onRename: renameGate,
                onCancelTool: () => setTool('select'),
                onContextMenu: (id, x, y) => id && setMenu({ id, x, y }),
                magnetic,
              },
              onActivate: (p) => {
                setSelPop(p)
                setSelGate(null)
              },
              onTransform: applyTransform,
            }}
          />
        ) : (
          <div className="fs-g-plotwrap">
            {!engineId ? (
              <div className="fs-empty">
                <p>{status === 'loading' ? 'Loading sample…' : 'Preparing sample…'}</p>
              </div>
            ) : (
              <PlotSurface
                x={view.x}
                y={isHist ? null : yDim}
                kind={plotKind}
                xAxis={xAxis}
                yAxis={yAxis}
                data={data}
                busy={busy || counts.pending}
                error={error}
                label={`${path} plot`}
                onBox={onBox}
                dotSize={dotSize}
                xControl={
                  <AxisControl
                    axis="x"
                    dim={view.x}
                    params={params}
                    onPick={(n) => setAxisParam('x', n)}
                    onTransform={(t, d) => applyTransform('x', t, d)}
                  />
                }
                yControl={
                  <AxisControl
                    axis="y"
                    dim={yDim}
                    params={params}
                    {...(isHist ? { fixedLabel: '% of max' } : {})}
                    onPick={(n) => setAxisParam('y', n)}
                    onTransform={(t, d) => applyTransform('y', t, d)}
                  />
                }
              >
                {(m, host) => (
                  <GateLayer
                    m={m}
                    host={host}
                    histogram={isHist}
                    gates={shownGates}
                    tailored={tailored}
                    counts={counts.data?.counts}
                    total={counts.data?.total}
                    parentCount={countOf(pop)}
                    tool={tool}
                    selectedId={selGate}
                    renamingId={renaming}
                    onSelect={(id) => setSelGate(id)}
                    onDrill={drill}
                    onCreate={createGate}
                    onCreateQuad={createQuad}
                    onEdit={editGates}
                    onStartRename={(id) => setRenaming(id)}
                    onRename={renameGate}
                    onCancelTool={() => setTool('select')}
                    onContextMenu={(id, x, y) => id && setMenu({ id, x, y })}
                    magnetic={magnetic}
                  />
                )}
              </PlotSurface>
            )}
          </div>
        )}
        <StatsStrip
          engine={engine}
          engineId={engineId}
          compVersion={compVersion}
          chain={statChain}
          pop={statPop}
          path={path}
          count={countOf(statPop)}
          parentCount={statPop ? countOf(parentOfStat) : total}
          total={total}
          dims={isHist ? [view.x] : [view.x, yDim]}
        />
      </section>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.id)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
