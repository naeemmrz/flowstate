import type { Engine } from '@flowstate/engine'
import {
  type Grid,
  gateColor,
  gridFromPoints,
  magneticPolygon,
  quadShapes,
  scaleShape,
} from '@flowstate/plot-engine'
import type { Dim, ParamInfo, Shape, TransformSpec } from '@flowstate/schemas'
import {
  axisNotes,
  descendants,
  type GateDoc,
  type GroupDoc,
  gatesForSample,
  newId,
  type PlotOverlay,
  type PlotView,
  populationPath,
  type SampleDoc,
  toEngineGates,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  BookOpen,
  ChevronDown,
  ClipboardCopy,
  ClipboardPaste,
  Combine,
  Copy,
  FolderInput,
  Hexagon,
  LayoutTemplate,
  Maximize,
  Minimize,
  Pencil,
  Scissors,
  Shapes,
  Trash2,
  Undo2,
  Users,
} from 'lucide-react'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { commands, formatShortcut } from '../../commands/registry'
import { EmptyState, PanelHeader } from '../../design-system/components'
import { useGateCounts, useRuntime } from '../../runtime'
import {
  selectedGateAtom,
  selectedPopAtom,
  selectedSampleAtom,
  toastAtom,
  viewAtom,
} from '../../shell/atoms'
import { useEngine } from '../../shell/EngineProvider'
import { HeightGrip } from '../analysis/HeightGrip'
import { useStoredSize } from '../analysis/useStoredSize'
import { AxisControl } from './AxisControl'
import { planApplyToGroups } from './applyToGroups'
import {
  axisPickerAtom,
  backgateAtom,
  dotSizeAtom,
  editForSampleAtom,
  type GateTool,
  gateSelAtom,
  gatingCollapsedAtom,
  MULTI_ROOT,
  maxPointsAtom,
  multiPopsAtom,
  renamingGateAtom,
  toolAtom,
  zoomAtom,
} from './atoms'
import { BooleanForm } from './BooleanForm'
import { useBackgate } from './backgate'
import { ContextMenu, type MenuEntry } from './ContextMenu'
import { axisIndexOf, reexpressShape } from './convert'
import { type EditUpdate, GateLayer } from './GateLayer'
import { GatingMlDialog } from './GatingMlDialog'
import {
  booleanParent,
  chainGates,
  checkName,
  copiedGateCount,
  copiedRoots,
  copyGates,
  defaultView,
  derivedRange,
  fittedRange,
  fmtCount,
  fullFit,
  gatesMissingParams,
  gatesOnPlot,
  gridPops,
  gridSplit,
  isFlatParam,
  keyboardMagnetic,
  nextGateName,
  type OuterSpread,
  paramLabel,
  pasteInto,
  plotLacking,
  popKey,
  quadNames,
  resolveView,
  robustFit,
  sameDim,
  sameTransform,
  sameWindow,
  unmapCommand,
  zoomKey,
} from './lib'
import { MoveToDialog } from './MoveToDialog'
import { MultiPlots } from './MultiPlots'
import { NewGateDialog } from './NewGateDialog'
import { OverlayMenu, OverlayPlot } from './OverlayMenu'
import { PlotSurface } from './PlotSurface'
import { PopulationTree } from './PopulationTree'
import { ApplyPresetDialog, SavePresetDialog } from './PresetDialogs'
import {
  type FitSample,
  fitSamplesOf,
  fitsAxis,
  type PopFitRequest,
  useFitSamples,
  usePopFit,
} from './popFit'
import type { AppliedPreset, GatingPreset } from './presets'
import { SignedName } from './SignedName'
import { StatsStrip } from './StatsStrip'
import { Toolbar } from './Toolbar'
import {
  axesKeyOf,
  HIST_AXIS,
  type PlotKindLite,
  useAxis,
  useFullRange,
  usePlotData,
} from './usePlotData'
import './gating.css'
import { useSettings } from '../../shell/settings'
import { modalOpen } from '../../shell/useShortcuts'
import { confirmGateDelete, confirmGatesDelete, topGates } from './confirmGate'
import { cutAtom, type Place, planMove, siblingStep } from './treeMove'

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
      <EmptyState
        icon={Shapes}
        title="No samples yet"
        hint="Import FCS files in the Workspace, then come back here to gate them."
        action={{ label: 'Go to Workspace', onClick: () => setAppView('workspace') }}
      />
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

/** Skeleton of the plot area with the load progress; the axis pickers stay disabled until ready. */
function LoadingPlot({
  name,
  x,
  y,
  params,
  fraction,
  waiting,
}: {
  name: string
  x: Dim
  y: Dim | null
  params: ParamInfo[]
  fraction: number | null
  waiting: boolean
}) {
  const pct = fraction === null ? null : Math.min(100, Math.max(0, Math.round(fraction * 100)))
  const label = (d: Dim) => {
    const info = params.find((p) => p.name === d.param)
    return info ? paramLabel(info) : d.param
  }
  return (
    <div className="fs-g-loading" data-testid="gating-loading" aria-busy="true">
      <div className="fs-g-skeleton" aria-hidden="true" />
      <p className="fs-g-loadtext fs-num" role="status" data-testid="gating-loading-text">
        {waiting ? 'Waiting to load' : 'Loading'} {name}…{pct === null ? '' : ` ${pct}%`}
      </p>
      <div className="fs-g-loadaxes">
        <button type="button" className="fs-g-axisbtn" disabled data-testid="axis-x-loading">
          X axis: {label(x)}
        </button>
        <button type="button" className="fs-g-axisbtn" disabled data-testid="axis-y-loading">
          {y ? `Y axis: ${label(y)}` : 'Y axis: % of max'}
        </button>
      </div>
    </div>
  )
}

/** Focus is in a text field (or select box): the browser's own editing keys apply. */
function typingInField(): boolean {
  const a = document.activeElement
  return (
    a instanceof HTMLElement && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))
  )
}

/** Focus in a text field, or text selected on the page: copy / paste are the browser's then. */
function typingOrSelecting(): boolean {
  if (typingInField()) return true
  const sel = window.getSelection()
  return !!sel && !sel.isCollapsed && sel.toString().trim() !== ''
}

const clampBins = (n: number) => Math.min(512, Math.max(96, Math.round(n / 32) * 32))

function GatingBody({ engine, sample }: { engine: Engine; sample: SampleDoc }) {
  const store = useStore()
  const doc = useWorkspace((s) => s.doc)
  const rawDispatch = useWorkspace((s) => s.dispatch)
  // views and gates belong to the group: keep a mapped sample's channel names out of them
  const dispatch = useCallback<typeof rawDispatch>(
    (cmd, coalesce, opts) => rawDispatch(unmapCommand(sample, cmd), coalesce, opts),
    [rawDispatch, sample],
  )
  const setToast = useSetAtom(toastAtom)
  const setSelSample = useSetAtom(selectedSampleAtom)
  const [selPop, setSelPop] = useAtom(selectedPopAtom)
  const [bgPop, setBgPop] = useAtom(backgateAtom)
  const [selGate, setSelGate] = useAtom(selectedGateAtom)
  const [tool, setTool] = useAtom(toolAtom)
  const [editSample, setEditSample] = useAtom(editForSampleAtom)
  const [renaming, setRenaming] = useAtom(renamingGateAtom)
  const setAxisPicker = useSetAtom(axisPickerAtom)
  const maxPoints = useAtomValue(maxPointsAtom)
  const dotSize = useAtomValue(dotSizeAtom)
  const [multiRaw, setMulti] = useAtom(multiPopsAtom)
  const [gateSelRaw, setGateSel] = useAtom(gateSelAtom)
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const [coordsOpen, setCoordsOpen] = useState(false)
  const [presetDialog, setPresetDialog] = useState<'save' | 'apply' | null>(null)
  const [gmlOpen, setGmlOpen] = useState(false)
  /** Population the apply dialog starts under: a gate when opened from its menu, else All events. */
  const [presetUnder, setPresetUnder] = useState<string | null>(null)

  const group = doc.groups[sample.groupId] as GroupDoc
  const engineId = useRuntime((s) => s.engineIds[sample.id])
  const status = useRuntime((s) => s.status[sample.id])
  const sampleStatus = useRuntime((s) => s.status)
  const runtimeError = useRuntime((s) => s.errors[sample.id])
  const compVersion = useRuntime((s) => s.compVersion[sample.id] ?? 0)
  const counts = useGateCounts(sample.id)
  const loadInfo = useRuntime((s) => s.loading)

  const allGates = useMemo(() => gatesForSample(doc, sample.id), [doc, sample.id])
  const engineGates = useMemo(() => toEngineGates(allGates), [allGates])
  const tailored = useMemo(
    () => new Set(Object.keys(group.tailored[sample.id] ?? {})),
    [group.tailored, sample.id],
  )

  const missing = useMemo(() => gatesMissingParams(allGates, sample), [allGates, sample])

  const pop = selPop && group.gates[selPop] ? selPop : null
  // Gates picked together: live only while the selected gate is among them.
  const gateSel = useMemo(() => {
    if (!selGate || !gateSelRaw.includes(selGate)) return []
    const ids = gateSelRaw.filter((id) => group.gates[id])
    return ids.length > 1 ? ids : []
  }, [gateSelRaw, selGate, group.gates])
  const gateSelSet = useMemo(() => (gateSel.length > 1 ? new Set(gateSel) : undefined), [gateSel])
  // biome-ignore lint/correctness/useExhaustiveDependencies: drop a stale set when the selection moves elsewhere
  useEffect(() => {
    if (gateSelRaw.length > 0 && !(selGate && gateSelRaw.includes(selGate))) setGateSel([])
  }, [selGate, gateSelRaw])
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear once when the body (group) mounts
  useEffect(() => setGateSel([]), [])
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
  // Default 2×2 grid: the anchor population (picked in the tree) and the populations under it.
  // Activating one of its plots keeps the grid where it is; any other change of population re-anchors.
  const layout = useSettings((s) => s.gatingLayout)
  const setLayout = (v: 'single' | 'grid') => useSettings.getState().set({ gatingLayout: v })
  const [anchorSt, setAnchorSt] = useState({ pop, anchor: pop })
  if (anchorSt.pop !== pop) setAnchorSt({ pop, anchor: pop })
  const anchor =
    anchorSt.pop === pop && (anchorSt.anchor === null || group.gates[anchorSt.anchor])
      ? anchorSt.anchor
      : pop
  const autoPops = useMemo(() => {
    const out = gridPops(allGates, anchor)
    return out.includes(pop) ? out : gridPops(allGates, pop)
  }, [allGates, anchor, pop])
  const gridOn = multiOn || layout === 'grid'
  const view = useMemo(() => resolveView(doc, sample, group, pop), [doc, sample, group, pop])
  // A file with one plottable parameter (Time aside) can only be shown as a histogram.
  const oneDim = useMemo(
    () => sample.params.filter((p) => p.kind !== 'time').length < 2,
    [sample.params],
  )
  const isHist = oneDim || view.kind === 'histogram' || view.y === null
  const yDim: Dim = view.y ?? defaultView(doc, sample, pop).y ?? view.x
  // Zoom and Fit live outside the document (not undo steps), per plot and axes.
  const [zooms, setZooms] = useAtom(zoomAtom)
  const zk = zoomKey(group.id, pop, view.x, isHist ? null : yDim)
  const zoomed = zooms[zk]
  const xRange = zoomed ? zoomed.xRange : view.xRange
  const yRange = zoomed ? zoomed.yRange : view.yRange

  const paramRange = (name: string) => sample.params.find((p) => p.name === name)?.range ?? 262144
  /** Linear axes whose data sit in a small part of the nominal range open fitted to the data instead. */
  const fitted = (d: Dim) => fittedRange(sample, d)
  // A gated population's plot opens fitted to its events in every sample of the group, on linear
  // axes only (see popFit).
  const fitSamples = useFitSamples(doc, group, pop)
  const fitReq = (d: Dim, set: [number, number] | null): PopFitRequest | null =>
    pop && engineId && !set && fitsAxis(d) && fitSamples.length > 0
      ? {
          engine,
          samples: fitSamples,
          pop,
          dim: d,
          paramRange: paramRange(d.param),
          derived: derivedRange(sample, d),
        }
      : null
  const popFit = usePopFit([fitReq(view.x, xRange), isHist ? null : fitReq(yDim, yRange)])
  const xAxis = useAxis(
    engine,
    popFit ? view.x : null,
    paramRange(view.x.param),
    xRange ?? popFit?.[0] ?? (pop ? derivedRange(sample, view.x) : fitted(view.x)),
  )
  const yAxisReal = useAxis(
    engine,
    isHist || !popFit ? null : yDim,
    paramRange(yDim.param),
    yRange ?? popFit?.[1] ?? (pop ? derivedRange(sample, yDim) : fitted(yDim)),
  )
  const yAxis = isHist ? HIST_AXIS : yAxisReal
  // The scale's full extent: sides of gates drawn to it are open-ended (a zoomed edge is not).
  const fullX = useFullRange(engine, view.x, paramRange(view.x.param), derivedRange(sample, view.x))
  const fullY = useFullRange(
    engine,
    isHist ? null : yDim,
    paramRange(yDim.param),
    isHist ? null : derivedRange(sample, yDim),
  )
  const full = fullX && (isHist || fullY) ? { x: fullX, y: isHist ? null : fullY } : undefined

  const [box, setBox] = useState({ w: 480, h: 360 })
  const onBox = useCallback(
    (b: { w: number; h: number }) =>
      setBox((o) => (o.w === b.w && o.h === b.h ? o : { w: b.w, h: b.h })),
    [],
  )
  const bins: [number, number] = [clampBins(box.w / 2), clampBins(box.h / 2)]

  const chain = useMemo(() => chainGates(engineGates, pop), [engineGates, pop])
  // While the sample is (re)loading, a placeholder replaces the plot: nothing stale is drawn.
  const loadingNow = !engineId || status === 'loading'
  const ready = !loadingNow && !!xAxis && !!yAxis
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

  const backgate = useBackgate({
    engine,
    engineId,
    compVersion,
    engineGates,
    gates: group.gates,
    gateOrder: group.gateOrder,
    pop,
    x: view.x,
    y: isHist ? null : yDim,
  })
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
    gateSel,
    multi,
    isHist,
    yDim,
    tool,
    bounds: { xAxis, yAxis },
    zk,
    yRange,
  })
  S.current = {
    view,
    pop,
    group,
    sample,
    doc,
    selGate,
    gateSel,
    multi,
    isHist,
    yDim,
    tool,
    bounds: { xAxis, yAxis },
    zk,
    yRange,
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
    setGateSel([])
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
  /** Gates whose first name box is still due: naming them joins the step that drew them. */
  const fresh = useRef(new Map<string, string>())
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
    const key = `gate-new-${id}`
    dispatch({ type: 'addGate', groupId: group.id, gate, view: ensureView() }, key)
    fresh.current.set(id, key)
    finishCreate(id, sticky)
    setRenaming(id)
  }
  const createQuad = (x: number, y: number, sticky: boolean) => {
    const quadId = newId()
    const color = gateColor(Object.keys(group.gates).length)
    const pi = (d: Dim | null) => sample.params.find((p) => p.name === d?.param)
    const names = quadNames(pi(view.x) ?? view.x.param, pi(yDim) ?? yDim.param)
    const gates: GateDoc[] = quadShapes(x, y).map((shape, i) => ({
      id: newId(),
      name: names[i] ?? `Q${i + 1}`,
      parent: pop,
      dims: [view.x, yDim],
      shape,
      color,
      quadId,
    }))
    const key = `quad-new-${quadId}`
    dispatch({ type: 'addGates', groupId: group.id, gates }, key)
    const v = ensureView()
    dispatch({ type: 'setView', groupId: group.id, popKey: v.popKey, view: v.view }, key)
    for (const g of gates) fresh.current.set(g.id, key)
    finishCreate(gates[0]?.id ?? '', sticky)
    // Name the quadrants right away (Tab moves to the next one).
    setRenaming(gates[0]?.id ?? null)
  }
  const editGates = (updates: EditUpdate[], key: string) => {
    const now = useWorkspace.getState().doc.groups[group.id]?.gates ?? {}
    for (const u of updates) {
      // the gate went while it was being dragged (deleted, undone): nothing to edit
      if (!now[u.id]) continue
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
          {
            type: 'updateGate',
            groupId: group.id,
            gateId: u.id,
            patch: {
              shape: u.shape,
              ...(u.quadTilt !== undefined ? { quadTilt: u.quadTilt } : {}),
            },
          },
          key,
        )
      }
    }
  }
  const say = (text: string) => setToast({ id: Date.now(), text })
  /** Apply a typed name: empty reverts (with a message), duplicates are allowed but flagged. */
  const commitName = (id: string, raw: string) => {
    const key = fresh.current.get(id)
    fresh.current.delete(id)
    const g = S.current.group.gates[id]
    if (!g) return
    const r = checkName(S.current.group.gates, id, raw)
    if (r.message) say(r.message)
    if (r.name !== null && r.name !== g.name)
      dispatch(
        {
          type: 'updateGate',
          groupId: S.current.group.id,
          gateId: id,
          patch: { name: r.name },
        },
        key,
        key ? { amend: true } : undefined,
      )
  }
  const renameGate = (id: string, name: string | null) => {
    if (store.get(renamingGateAtom) !== id) return
    setRenaming(null)
    if (name !== null) commitName(id, name)
    else fresh.current.delete(id)
  }
  const deleteGate = async (id: string) => {
    const g = S.current.group.gates[id]
    if (!g || !(await confirmGateDelete(S.current.group.gates, id))) return
    const grp = S.current.group
    if (!grp.gates[id]) return
    const gone = new Set([id, ...descendants(grp.gates, id)])
    dispatch({ type: 'removeGate', groupId: grp.id, gateId: id })
    if (S.current.selGate && gone.has(S.current.selGate)) setSelGate(null)
    if (S.current.pop && gone.has(S.current.pop)) setSelPop(g.parent)
    const n = gone.size - 1
    setToast({
      id: Date.now(),
      text:
        n > 0 ? `Deleted ${g.name} and ${n} child gate${n === 1 ? '' : 's'}` : `Deleted ${g.name}`,
      action: { label: 'Undo', run: () => void commands.run('edit.undo') },
    })
  }

  /** Delete several gates in one step (those under a deleted gate go with it). */
  const deleteGates = async (ids: string[]) => {
    const g0 = S.current.group
    if (ids.filter((id) => g0.gates[id]).length < 2) {
      const only = ids.find((id) => g0.gates[id])
      if (only) await deleteGate(only)
      return
    }
    if (!(await confirmGatesDelete(g0.gates, ids))) return
    const grp = S.current.group
    const roots = topGates(grp.gates, ids)
    if (roots.length === 0) return
    const gone = new Set(roots.flatMap((id) => [id, ...descendants(grp.gates, id)]))
    const key = `delete-gates-${Date.now()}`
    for (const id of roots) dispatch({ type: 'removeGate', groupId: grp.id, gateId: id }, key)
    setGateSel([])
    setSelGate(null)
    let up: string | null = S.current.pop
    const seen = new Set<string>()
    while (up && gone.has(up) && !seen.has(up)) {
      seen.add(up)
      up = grp.gates[up]?.parent ?? null
    }
    if (S.current.pop && gone.has(S.current.pop)) setSelPop(up)
    setToast({
      id: Date.now(),
      text: `Deleted ${gone.size} gate${gone.size === 1 ? '' : 's'}`,
      action: { label: 'Undo', run: () => void commands.run('edit.undo') },
    })
  }
  /** Click on a plot: select the gate; Shift+click adds it to (or removes it from) the selection. */
  const selectOnPlot = (id: string | null, extend?: boolean) => {
    if (!extend) {
      setGateSel([])
      setSelGate(id)
      return
    }
    if (!id) return
    const cur = gateSel.length > 0 ? gateSel : selGate ? [selGate] : []
    if (!cur.includes(id)) {
      setGateSel([...cur, id])
      setSelGate(id)
      return
    }
    const next = cur.filter((x) => x !== id)
    setGateSel(next.length > 1 ? next : [])
    setSelGate(next.length > 0 ? (next[next.length - 1] as string) : null)
  }
  /**
   * Ctrl+A on the plot: every gate drawn on it; pressed again with all of those selected, every
   * gate of the sample's tree.
   */
  const selectAllGates = () => {
    const cur = new Set(gateSel.length > 0 ? gateSel : selGate ? [selGate] : [])
    const shownIds = shownGates.map((g) => g.id)
    const treeIds = allGates.map((g) => g.id)
    const ids =
      shownIds.length > 0 && !shownIds.every((id) => cur.has(id))
        ? shownIds
        : treeIds.every((id) => cur.has(id))
          ? []
          : treeIds
    const first = ids[0]
    if (first === undefined) return
    setGateSel(ids)
    setSelGate(first)
  }

  // ---------- sample-only edits ----------
  // "This sample only" is armed for the sample it was turned on for; switching sample disarms it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset whenever the sample changes
  useEffect(() => setEditSample(false), [sample.id, setEditSample])
  /** Make this sample's version of a gate the group gate (and drop the tailoring), one undo step. */
  const promoteTailored = (id: string) => {
    const t = group.tailored[sample.id]?.[id]
    if (!t) return
    const key = `promote-${id}-${Date.now()}`
    dispatch({ type: 'updateGate', groupId: group.id, gateId: id, patch: { shape: t } }, key)
    dispatch(
      { type: 'tailorGate', groupId: group.id, sampleId: sample.id, gateId: id, shape: null },
      key,
    )
    say(
      `Every sample in ${group.name} now uses this version of ${group.gates[id]?.name ?? 'the gate'}`,
    )
  }

  // ---------- tree structure: copy / paste / reparent / boolean ----------
  const copyGate = (id: string) => {
    const g = S.current.group.gates[id]
    if (!g) return
    store.set(cutAtom, null)
    copyGates(S.current.group.gates, id)
    const n = descendants(S.current.group.gates, id).length
    say(`Copied ${g.name}${n ? ` and ${n} child gate${n === 1 ? '' : 's'}` : ''}`)
  }
  /** Gates Ctrl+C copies: the multi-selection, else the selected gate, else populations picked in the tree. */
  const copyTargets = (): string[] => {
    const s = S.current
    if (s.gateSel.length > 1) return s.gateSel
    if (s.selGate) return [s.selGate]
    const picked = s.multi.filter((id) => id !== MULTI_ROOT && s.group.gates[id])
    return picked.length > 1 ? picked : []
  }
  const copySelection = () => {
    const ids = copyTargets()
    const [first] = ids
    if (first === undefined) return
    if (ids.length === 1) return copyGate(first)
    const gates = S.current.group.gates
    store.set(cutAtom, null)
    copyGates(gates, ids)
    const n = copiedGateCount()
    say(`Copied ${ids.length} gates${n > ids.length ? ` and their child gates (${n} in all)` : ''}`)
  }
  const pasteGates = () => {
    const s = S.current
    let target = s.selGate && s.group.gates[s.selGate] ? s.selGate : s.pop
    // Pasting onto a gate just copied puts the copy next to it, not inside it.
    if (target && copiedRoots().includes(target)) target = s.group.gates[target]?.parent ?? null
    // A cut gate (Ctrl+X) moves into the target: one undo step.
    const cut = store.get(cutAtom)
    if (cut && cut.groupId === s.group.id && s.group.gates[cut.id]) {
      if (target === cut.id) target = s.group.gates[cut.id]?.parent ?? null
      if (moveGate(cut.id, { parent: target })) store.set(cutAtom, null)
      return
    }
    const gates = pasteInto(s.group.gates, target, newId)
    if (!gates?.[0]) return say('Nothing to paste: copy a gate first (Ctrl+C)')
    // one dispatch: pasting a set is one undo step
    dispatch({ type: 'addGates', groupId: s.group.id, gates })
    const where = target ? (s.group.gates[target]?.name ?? 'population') : 'All events'
    const roots = gates.filter((g) => g.parent === target)
    if (roots.length > 1) {
      setGateSel(roots.map((g) => g.id))
      setSelGate(roots[roots.length - 1]?.id ?? gates[0].id)
      say(`Pasted ${roots.length} gates (${gates.length} with children) into ${where}`)
      return
    }
    setSelGate(gates[0].id)
    say(
      `Pasted ${gates[0].name}${gates.length > 1 ? ` and ${gates.length - 1} child gates` : ''} into ${where}`,
    )
  }
  /** Apply the selected gates (with the ones above and below them) to every other group. */
  const applyToAllGroups = () => {
    const s = S.current
    const ids = gateSel.length > 0 ? gateSel : s.selGate ? [s.selGate] : []
    if (ids.length === 0) return say('Select a gate first')
    // a gate tailored to the sample on screen is applied as shown there
    const plan = planApplyToGroups(s.doc, s.group.id, ids, newId, s.group.tailored[s.sample.id])
    const todo = plan.filter(
      (p) => !p.skipped && (p.adds.length > 0 || p.updates.length > 0 || p.renames.length > 0),
    )
    if (todo.length === 0)
      return say(
        plan.length === 0
          ? 'There is no other group to apply the gates to'
          : plan.some((p) => p.skipped)
            ? `Not applied: ${plan
                .filter((p) => p.skipped)
                .map((p) => `${p.name} (${p.skipped})`)
                .join('; ')}`
            : 'Every group already has these gates',
      )
    const key = `apply-all-groups-${Date.now()}`
    const label = 'Apply gates to all groups'
    for (const p of todo) {
      if (p.adds.length > 0)
        dispatch({ type: 'addGates', groupId: p.groupId, gates: p.adds }, key, { label })
      for (const r of p.renames)
        dispatch(
          { type: 'updateGate', groupId: p.groupId, gateId: r.id, patch: { name: r.name } },
          key,
          { label },
        )
      for (const u of p.updates)
        dispatch(
          { type: 'updateGate', groupId: p.groupId, gateId: u.id, patch: { shape: u.shape } },
          key,
          { label },
        )
    }
    const skipped = plan.filter((p) => p.skipped)
    say(
      `Applied to ${todo.length} group${todo.length === 1 ? '' : 's'}${
        skipped.length > 0
          ? `; left out ${skipped.map((p) => `${p.name} (${p.skipped})`).join(', ')}`
          : ''
      } · ${formatShortcut('mod+z')} to undo`,
    )
  }
  const applyPresetGates = (r: AppliedPreset, p: GatingPreset) => {
    const key = `preset-${p.id}-${Date.now()}`
    // Samples that cannot take the gates go to (or are alone in) a new group made in the same step.
    if (r.plan) {
      dispatch({ type: 'addGroup', id: r.plan.group.id, name: r.plan.group.name }, key, {
        label: `Apply gating preset ${p.name}`,
      })
      dispatch({ type: 'moveSamples', sampleIds: r.plan.move, groupId: r.plan.group.id }, key)
    }
    const gid =
      r.plan && r.gates.length && r.plan.move.includes(S.current.sample.id)
        ? r.plan.group.id
        : S.current.group.id
    for (const id of r.replaces ?? [])
      if (gid === S.current.group.id && S.current.group.gates[id])
        dispatch({ type: 'removeGate', groupId: gid, gateId: id }, key, {
          label: `Apply gating preset ${p.name}`,
        })
    dispatch({ type: 'addGates', groupId: gid, gates: r.gates }, key, {
      label: `Apply gating preset ${p.name}`,
    })
    for (const [k, view] of Object.entries(r.views))
      dispatch({ type: 'setView', groupId: gid, popKey: k, view }, key)
  }
  /** Move a gate under another population or among its siblings (see treeMove.ts); true when moved. */
  const moveGate = (id: string, place: Place): boolean => {
    const grp = S.current.group
    const plan = planMove(grp.gates, grp.gateOrder, id, place)
    if (!plan) return false
    if (!plan.ok) {
      say(plan.text)
      return false
    }
    const { parent, before, after } = place
    dispatch({
      type: 'reparentGate',
      groupId: grp.id,
      gateId: id,
      parent,
      ...(before !== undefined ? { before } : {}),
      ...(after !== undefined ? { after } : {}),
    })
    setToast({
      id: Date.now(),
      text: plan.text,
      action: { label: 'Undo', run: () => void commands.run('edit.undo') },
    })
    return true
  }
  const cutGate = (id: string) => {
    const g = S.current.group.gates[id]
    if (!g) return
    store.set(cutAtom, { groupId: S.current.group.id, id })
    say(`Cut ${g.name}: select a population and press ${formatShortcut('mod+v')} to move it there`)
  }
  const [moveFor, setMoveFor] = useState<string | null>(null)
  const [boolFor, setBoolFor] = useState<string[] | null>(null)
  const createBoolean = (
    op: 'and' | 'or' | 'not',
    operands: string[],
    negate: boolean[],
    name: string | null,
  ) => {
    const id = newId()
    const anyNot = negate.some(Boolean)
    const gate: GateDoc = {
      id,
      name: name ?? nextGateName(group.gates, op === 'not' ? 'Not' : op === 'and' ? 'And' : 'Or'),
      parent: booleanParent(group.gates, op, operands, negate),
      dims: [],
      shape: { kind: 'boolean', op, operands, ...(anyNot ? { negate } : {}) },
      color: gateColor(Object.keys(group.gates).length),
    }
    dispatch({ type: 'addGate', groupId: group.id, gate })
    setBoolFor(null)
    setSelGate(id)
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
  // Enter with the quadrant tool: centred between the populations; with the magnetic tool: round
  // the densest population
  const median = useCallback(() => (magnetGrid ? gridSplit(magnetGrid) : null), [magnetGrid])
  const keyMagnetic = useCallback(
    () => (magnetGrid ? keyboardMagnetic(magnetGrid) : null),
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
      {
        label: 'Copy',
        hint: `Copy this gate and its child gates (${formatShortcut('mod+c')})`,
        icon: <ClipboardCopy size={13} />,
        onSelect: () => copyGate(id),
      },
      {
        label: 'Cut',
        hint: `Move this gate with the next paste (${formatShortcut('mod+x')})`,
        icon: <Scissors size={13} />,
        onSelect: () => cutGate(id),
      },
      {
        label: 'Paste into this population',
        hint: `Paste copied gates as children of this population (${formatShortcut('mod+v')})`,
        icon: <ClipboardPaste size={13} />,
        onSelect: () => {
          setSelGate(id)
          S.current.selGate = id
          pasteGates()
        },
      },
      {
        label: 'Move to…',
        hint: 'Move this gate and its child gates under another population',
        icon: <FolderInput size={13} />,
        onSelect: () => setMoveFor(id),
      },
      ...(siblingStep(group.gates, group.gateOrder, id, -1)
        ? [
            {
              label: 'Move up',
              hint: 'Put this gate before the one above it (Alt+Up in the tree)',
              icon: <ArrowUp size={13} />,
              onSelect: () => {
                const to = siblingStep(group.gates, group.gateOrder, id, -1)
                if (to) moveGate(id, to)
              },
            },
          ]
        : []),
      ...(siblingStep(group.gates, group.gateOrder, id, 1)
        ? [
            {
              label: 'Move down',
              hint: 'Put this gate after the one below it (Alt+Down in the tree)',
              icon: <ArrowDown size={13} />,
              onSelect: () => {
                const to = siblingStep(group.gates, group.gateOrder, id, 1)
                if (to) moveGate(id, to)
              },
            },
          ]
        : []),
      {
        label: 'Apply to all groups',
        hint: 'Copy this gate (with the gates above and below it) to every other group, replacing the same gate where it exists',
        icon: <Users size={13} />,
        onSelect: () => {
          setSelGate(id)
          S.current.selGate = id
          applyToAllGroups()
        },
      },
      {
        label: 'Combine (AND / OR / NOT)…',
        hint: 'Make a boolean gate from this and other populations',
        icon: <Combine size={13} />,
        onSelect: () => setBoolFor([id]),
      },
      {
        label: 'Apply gating preset under this population…',
        hint: 'Add a saved gating preset inside this population',
        icon: <BookOpen size={13} />,
        onSelect: () => {
          setPresetUnder(id)
          setPresetDialog('apply')
        },
      },
      {
        label: 'Show gating strategy in layout',
        hint: 'Add a layout page plotting each gate on its parent, from all events down to here',
        icon: <LayoutTemplate size={13} />,
        onSelect: () => {
          void import('../layout/actions').then((m) => m.showGatingStrategy(sample.id, id))
        },
      },
      null,
      ...(isTailored
        ? [
            {
              label: 'Apply this version to group',
              hint: 'Every sample in the group uses this sample’s version of the gate',
              icon: <Users size={13} />,
              onSelect: () => promoteTailored(id),
            },
            {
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
            },
          ]
        : [
            {
              label: 'Edit for this sample only',
              hint: 'Further edits change only this sample',
              icon: <Users size={13} />,
              onSelect: () => setEditSample(true),
            },
          ]),
      null,
      {
        label: 'Delete',
        hint: 'Delete this gate and everything inside it',
        icon: <Trash2 size={13} />,
        danger: true,
        onSelect: () => void deleteGate(id),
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
  /**
   * Change the scale of one axis. Gates drawn on that axis of this plot are re-expressed so they keep
   * selecting the same events. With `asDefault` the scale also becomes the workspace default for the
   * parameter: every sample's own scale for it is cleared and every gate and plot of any group that
   * showed the parameter on the old scale follows. One undo step either way.
   */
  const applyTransform = (axis: 'x' | 'y', next: TransformSpec, asDefault: boolean) => {
    queue.current = queue.current.then(async () => {
      const s = S.current
      const dim = axis === 'x' ? s.view.x : s.yDim
      const key = `tf-${popKey(s.pop)}-${axis}-${Math.floor(Date.now() / 4000)}`
      const changed = !sameTransform(dim.transform, next)
      try {
        const groups = asDefault ? Object.values(s.doc.groups) : [s.group]
        const onAxis = (g: GateDoc) =>
          g.shape.kind !== 'boolean' && axisIndexOf(g.dims, dim.param, dim.transform) !== null
        const updates: {
          groupId: string
          g: GateDoc
          shape: Shape
          dims: Dim[]
          tailored: Record<string, Shape>
        }[] = []
        if (changed) {
          for (const grp of groups) {
            const targets = Object.values(grp.gates).filter(
              (g) => onAxis(g) && (asDefault || g.parent === s.pop),
            )
            for (const g of targets) {
              const ai = axisIndexOf(g.dims, dim.param, dim.transform) as 0 | 1
              const shape = await reexpressShape(engine, g.shape, ai, dim.transform, next)
              const tail: Record<string, Shape> = {}
              for (const [sid, overrides] of Object.entries(grp.tailored)) {
                const o = overrides[g.id]
                if (o) tail[sid] = await reexpressShape(engine, o, ai, dim.transform, next)
              }
              const dims = g.dims.map((d, i) => (i === ai ? { ...d, transform: next } : d))
              updates.push({ groupId: grp.id, g, shape, dims, tailored: tail })
            }
          }
        }
        for (const u of updates) {
          dispatch(
            {
              type: 'updateGate',
              groupId: u.groupId,
              gateId: u.g.id,
              patch: { shape: u.shape, dims: u.dims },
            },
            key,
          )
          for (const [sid, shape] of Object.entries(u.tailored)) {
            dispatch(
              { type: 'tailorGate', groupId: u.groupId, sampleId: sid, gateId: u.g.id, shape },
              key,
            )
          }
        }
        if (changed) {
          const nd: Dim = { ...dim, transform: next }
          const v = S.current.view
          dispatch(
            {
              type: 'setView',
              groupId: s.group.id,
              popKey: popKey(s.pop),
              view:
                axis === 'x'
                  ? { ...v, y: v.y ?? S.current.yDim, x: nd, xRange: null }
                  : { ...v, y: nd, yRange: null },
            },
            key,
          )
        }
        if (!asDefault) return
        // Remembered plots elsewhere that showed the parameter on the old scale move to the new one.
        const same = (d: Dim | null) => !!d && sameDim(d, dim)
        for (const grp of groups) {
          for (const [pk, v] of Object.entries(grp.views)) {
            if (grp.id === s.group.id && pk === popKey(s.pop)) continue
            if (!changed || (!same(v.x) && !same(v.y))) continue
            const nv: PlotView = {
              ...v,
              ...(same(v.x) ? { x: { ...v.x, transform: next }, xRange: null } : {}),
              ...(same(v.y) && v.y ? { y: { ...v.y, transform: next }, yRange: null } : {}),
            }
            dispatch({ type: 'setView', groupId: grp.id, popKey: pk, view: nv }, key)
          }
        }
        dispatch({ type: 'setTransformDefault', param: dim.param, spec: next }, key)
        for (const sm of Object.values(useWorkspace.getState().doc.samples)) {
          if (sm.transforms[dim.param])
            dispatch(
              { type: 'setSampleTransform', sampleId: sm.id, param: dim.param, spec: null },
              key,
            )
        }
      } catch (e) {
        setToast({ id: Date.now(), text: e instanceof Error ? e.message : String(e) })
      }
    })
  }

  const fitAxes = useCallback(async () => {
    const s = S.current
    /**
     * Fit: the range nearly every plotted event lies in over the group's loaded samples (see
     * `robustFit`: far outliers are left off). Pressed again on a plot so fitted: every event
     * (`fullFit`). Not remembered as the plot's opening range, so Reset still returns to that.
     */
    const rt = useRuntime.getState()
    const samples: FitSample[] = s.pop
      ? fitSamplesOf(s.doc, s.group, s.pop, rt.engineIds, rt.compVersion)
      : s.doc.sampleOrder.flatMap((id) => {
          const eid = rt.engineIds[id]
          return s.doc.samples[id]?.groupId === s.group.id && eid
            ? [{ engineId: eid, compVersion: rt.compVersion[id] ?? 0, chain: [] }]
            : []
        })
    type Fits = { bulk: [number, number] | null; all: [number, number] | null }
    const spreads = async (d: Dim): Promise<(OuterSpread | null)[]> =>
      Promise.all(
        samples.map(async (smp): Promise<OuterSpread | null> => {
          const res = await engine
            .stats({
              sample: smp.engineId,
              gates: smp.chain,
              populations: [s.pop],
              params: [d],
              stats: ['min', 'p0.1', 'p99.9', 'max'],
              space: 'scale',
            })
            .catch(() => null)
          const st = res?.results[s.pop ?? '__all__']
          const v = st && st.count > 0 ? st.params[d.param] : undefined
          return v
            ? {
                min: v.min ?? null,
                lo: v['p0.1'] ?? null,
                hi: v['p99.9'] ?? null,
                max: v.max ?? null,
              }
            : null
        }),
      )
    const fallback = async (d: Dim): Promise<[number, number] | null> => {
      // Derived axes (embeddings, PCs): every event, negatives included.
      const der = derivedRange(s.sample, d)
      if (der) return der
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
    const fits = async (d: Dim): Promise<Fits> => {
      const sp = await spreads(d)
      const bulk = robustFit(sp)
      if (bulk) return { bulk, all: fullFit(sp) ?? bulk }
      const f = await fallback(d)
      return { bulk: f, all: f }
    }
    const x = await fits(s.view.x)
    const y: Fits | null = s.isHist ? null : await fits(s.yDim)
    const leftOut = !sameWindow(x.bulk, x.all) || (!!y && !sameWindow(y.bulk, y.all))
    const atBulk =
      sameWindow(s.bounds.xAxis?.range, x.bulk) && (!y || sameWindow(s.bounds.yAxis?.range, y.bulk))
    const every = leftOut && atBulk
    const xr = every ? x.all : x.bulk
    const yr = y ? (every ? y.all : y.bulk) : null
    setZooms((z) => ({ ...z, [s.zk]: { xRange: xr, yRange: yr ?? s.yRange } }))
    if (every)
      setToast({ id: Date.now(), text: 'Every event is on the plot, far outliers included' })
    else if (leftOut)
      setToast({
        id: Date.now(),
        text: 'Fitted to the events; a few far outliers are off the plot. Fit (F) again shows every event',
      })
  }, [engine, setZooms, setToast])

  // ---------- zoom ----------
  /**
   * Zoom the plot's axes by `factor` (>1 zooms in) around a point given as fractions of the plot
   * (y = 0 at the bottom; default the centre). 'reset' returns to the default ranges. Zooming is
   * not an undo step.
   */
  const zoom = useCallback(
    (how: number | 'reset', at?: { fx: number; fy: number }) => {
      const s = S.current
      const { xAxis: xa, yAxis: ya } = s.bounds
      if (!xa || !ya) return
      const put = (xRange: [number, number] | null, yRange: [number, number] | null) =>
        setZooms((z) => ({ ...z, [s.zk]: { xRange, yRange } }))
      if (how === 'reset') return put(null, s.isHist ? s.yRange : null)
      const f = Math.min(8, Math.max(1 / 8, how))
      const around = (r: [number, number], t: number): [number, number] => {
        const c = r[0] + t * (r[1] - r[0])
        return [c - (c - r[0]) / f, c + (r[1] - c) / f]
      }
      put(around(xa.range, at?.fx ?? 0.5), s.isHist ? s.yRange : around(ya.range, at?.fy ?? 0.5))
    },
    [setZooms],
  )
  const onZoom = useCallback(
    (dir: 'in' | 'out' | 'reset') =>
      zoom(dir === 'reset' ? 'reset' : dir === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP),
    [zoom],
  )
  // Ctrl/Cmd +/-/0 zoom the active plot instead of the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || modalOpen()) return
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
  // Ctrl/Cmd + wheel (and trackpad pinch) over a plot zooms around the pointer; with the Pan tool,
  // the wheel alone does.
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const el = mainEl
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      // with the Pan tool the wheel zooms without Ctrl
      if (!(e.ctrlKey || e.metaKey) && S.current.tool !== 'pan') return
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

  const setKind = (k: PlotKindLite) => {
    let y = view.y ?? yDim
    // back from a histogram whose parameter is also the stored Y: a 2-D plot of one parameter
    // against itself says nothing, so Y goes to another of the default axes
    if (k !== 'histogram' && y.param === view.x.param) {
      const d = defaultView(doc, sample, pop)
      y = [d.y, d.x].find((c): c is Dim => !!c && c.param !== view.x.param) ?? y
    }
    setView({ ...view, y, kind: k })
  }
  // Histogram overlay: kept in the plot's view; only histograms draw it.
  const overlayOpen = useRef<(() => void) | null>(null)
  const setOverlay = (o: PlotOverlay | undefined) => {
    const { overlay: _old, ...rest } = view
    setView(o ? { ...rest, overlay: o } : rest)
  }
  /** An overlay needs the single large plot: leave the 2x2 grid when one is picked. */
  const pickOverlay = (o: PlotOverlay | undefined) => {
    setOverlay(o)
    if (o) {
      setMulti([])
      if (useSettings.getState().gatingLayout === 'grid')
        useSettings.getState().set({ gatingLayout: 'single' })
    }
  }
  const overlay =
    isHist && view.overlay && view.overlay.series.length > 0 ? view.overlay : undefined

  // ---------- samples ----------
  const flip = useCallback(
    (delta: number) => {
      // the order of the grouped list, not the import order
      const d = S.current.doc
      const order = d.groupOrder.flatMap((g) =>
        d.sampleOrder.filter((id) => d.samples[id]?.groupId === g),
      )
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

  /** Backgating on for the selected population, or off. */
  const toggleBackgate = useCallback(() => {
    const s = S.current
    // the population highlighted in the tree (what the Inspector shows), else the one plotted
    setBgPop((cur) => (cur ? null : (s.selGate ?? s.pop)))
  }, [setBgPop])

  // ---------- commands & shortcuts ----------
  useEffect(() => {
    const tools: [GateTool, string, string][] = [
      ['select', 'Select and edit gates', 'v'],
      ['pan', 'Pan the plot (gates stay put)', 'h'],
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
        id: 'gating.backgate',
        title: 'Backgate the selected population',
        group: 'Gating',
        shortcut: 'b',
        run: toggleBackgate,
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
          if (S.current.gateSel.length > 1) void actions.current.deleteGates(S.current.gateSel)
          else if (S.current.selGate) void deleteRef.current(S.current.selGate)
        },
      },
      {
        id: 'gating.delete.bs',
        title: 'Delete selected gate (Backspace)',
        group: 'Gating',
        shortcut: 'backspace',
        when: () => !!S.current.selGate,
        run: () => {
          if (S.current.gateSel.length > 1) void actions.current.deleteGates(S.current.gateSel)
          else if (S.current.selGate) void deleteRef.current(S.current.selGate)
        },
      },
      {
        id: 'gating.selectAll',
        title: 'Select all gates on the plot',
        group: 'Gating',
        shortcut: 'mod+a',
        // Text fields keep the native select-all.
        when: () => !typingInField(),
        run: () => actions.current.selectAllGates(),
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
      {
        id: 'gating.copy',
        title: 'Copy selected gates with their child gates',
        group: 'Gating',
        shortcut: 'mod+c',
        // Text fields and text selections keep the normal copy.
        when: () => !typingOrSelecting() && actions.current.copyTargets().length > 0,
        run: () => actions.current.copySelection(),
      },
      {
        id: 'gating.cut',
        title: 'Cut the selected gate (paste moves it)',
        group: 'Gating',
        shortcut: 'mod+x',
        when: () => !typingOrSelecting() && !!S.current.selGate,
        run: () => {
          if (S.current.selGate) actions.current.cutGate(S.current.selGate)
        },
      },
      {
        id: 'gating.paste',
        title: 'Paste gates into the selected population',
        group: 'Gating',
        shortcut: 'mod+v',
        when: () => !typingOrSelecting(),
        run: () => actions.current.pasteGates(),
      },
      {
        id: 'gating.overlay',
        title: 'Gating: overlay samples',
        group: 'Gating',
        run: () => {
          if (!S.current.isHist) {
            const v = S.current.view
            setView({ ...v, y: v.y ?? S.current.yDim, kind: 'histogram' })
          }
          setMulti([])
          useSettings.getState().set({ gatingLayout: 'single' })
          setTimeout(() => overlayOpen.current?.(), 60)
        },
      },
      {
        id: 'gating.boolean',
        title: 'Combine populations (AND / OR / NOT)…',
        group: 'Gating',
        run: () => actions.current.setBoolFor(S.current.selGate ? [S.current.selGate] : []),
      },
      {
        id: 'gating.focusPlot',
        title: 'Focus the plot',
        group: 'Gating',
        shortcut: 'F6',
        run: () => {
          document
            .querySelector<SVGElement>('[data-testid="gate-hitarea"]')
            ?.focus({ preventScroll: true })
        },
      },
      {
        id: 'gating.savePreset',
        title: 'Save the gating as a preset…',
        group: 'Gating',
        when: () => Object.keys(S.current.group.gates).length > 0,
        run: () => setPresetDialog('save'),
      },
      {
        id: 'gating.applyPreset',
        title: 'Apply gating preset…',
        group: 'Gating',
        run: () => setPresetDialog('apply'),
      },
      {
        id: 'gating.newGateCoords',
        title: 'New gate from coordinates…',
        group: 'Gating',
        run: () => setCoordsOpen(true),
      },
      {
        id: 'gating.exportGatingMl',
        title: 'Export gates as Gating-ML…',
        group: 'Gating',
        when: () => Object.keys(S.current.group.gates).length > 0,
        run: () => setGmlOpen(true),
      },
    ])
  }, [setTool, setAxisPicker, fitAxes, flip, setRenaming, setView, setMulti, toggleBackgate])
  const actions = useRef({
    cutGate,
    copyGate,
    copySelection,
    copyTargets,
    pasteGates,
    setBoolFor,
    say,
    selectAllGates,
    deleteGates,
  })
  actions.current = {
    cutGate,
    copyGate,
    copySelection,
    copyTargets,
    pasteGates,
    setBoolFor,
    say,
    selectAllGates,
    deleteGates,
  }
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
  const [collapsedIds, setCollapsedIds] = useAtom(gatingCollapsedAtom)
  const collapsed = useMemo(() => new Set(collapsedIds), [collapsedIds])
  const setCollapsed = (f: (c: Set<string>) => Set<string>) => setCollapsedIds([...f(collapsed)])
  const [listH, setListH] = useStoredSize('fs.g.samplesH', 248)
  const listRef = useRef<HTMLUListElement>(null)
  // the current sample stays in view when it changes (flipping, a click elsewhere)
  // biome-ignore lint/correctness/useExhaustiveDependencies: sample.id is the trigger
  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [sample.id])
  const sampleSections = useMemo(() => {
    const out: { groupId: string; name: string; ids: string[] }[] = []
    for (const gid of doc.groupOrder) {
      const ids = doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === gid)
      if (ids.length > 0) out.push({ groupId: gid, name: doc.groups[gid]?.name ?? gid, ids })
    }
    return out
  }, [doc.groupOrder, doc.sampleOrder, doc.samples, doc.groups])
  const multiGroup = sampleSections.length > 1
  const params = sample.params

  const unavailable = status === 'missing' || status === 'error'

  return (
    <div className="fs-g-root">
      <aside className="fs-g-side" aria-label="Samples and populations">
        <PanelHeader title="Samples" />
        <ul
          className="fs-g-samples"
          aria-label="Samples"
          ref={listRef}
          style={{ maxHeight: listH, minHeight: Math.min(listH, 64) }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
            const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.fs-g-samplebtn')]
            const i = all.indexOf(document.activeElement as HTMLButtonElement)
            const next = all[i + (e.key === 'ArrowDown' ? 1 : -1)]
            if (i < 0 || !next) return
            e.preventDefault()
            next.focus()
            next.click()
          }}
        >
          {sampleSections.map((sec) => (
            <Fragment key={sec.groupId}>
              {multiGroup && (
                <li
                  className="fs-g-grouphead"
                  data-current={sec.groupId === sample.groupId || undefined}
                >
                  <button
                    type="button"
                    aria-expanded={!collapsed.has(sec.groupId)}
                    title={`Gates drawn on one sample of ${sec.name} apply to all ${sec.ids.length} of its samples, unless a sample is edited on its own`}
                    onClick={() =>
                      setCollapsed((c) => {
                        const n = new Set(c)
                        if (n.has(sec.groupId)) n.delete(sec.groupId)
                        else n.add(sec.groupId)
                        return n
                      })
                    }
                  >
                    <ChevronDown
                      size={12}
                      style={{
                        transform: collapsed.has(sec.groupId) ? 'rotate(-90deg)' : undefined,
                      }}
                    />
                    <span className="fs-g-rowname">{sec.name}</span>
                    <span className="fs-g-dim fs-num">{sec.ids.length}</span>
                  </button>
                </li>
              )}
              {(!multiGroup || !collapsed.has(sec.groupId)) &&
                sec.ids.map((id) => {
                  const s = doc.samples[id]
                  if (!s) return null
                  const sg = doc.groups[s.groupId]
                  const own = Object.keys(sg?.tailored[id] ?? {}).filter((x) => sg?.gates[x])
                  return (
                    <li key={id} className={multiGroup ? 'fs-g-ingroup' : undefined}>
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
                        <span className="fs-g-rowname" title={s.name}>
                          {s.name}
                        </span>
                        {own.length > 0 && (
                          <span
                            className="fsx-chip fsx-chip-accent fs-g-sampletail"
                            data-testid="sample-tailored"
                            data-tip={`This sample has its own version of ${own.length} gate${own.length === 1 ? '' : 's'}`}
                          >
                            tailored {own.length}
                          </span>
                        )}
                        {sampleStatus[id] === 'missing' || sampleStatus[id] === 'error' ? (
                          <span
                            className="fs-g-dim fs-g-samplebad"
                            data-testid="sample-unavailable"
                            title={
                              sampleStatus[id] === 'missing'
                                ? 'The FCS data for this sample is not in the project'
                                : 'This sample could not be loaded'
                            }
                          >
                            {sampleStatus[id] === 'missing' ? 'data missing' : 'not loaded'}
                          </span>
                        ) : (
                          <span className="fs-g-dim fs-num">{s.nEvents.toLocaleString()}</span>
                        )}
                      </button>
                    </li>
                  )
                })}
            </Fragment>
          ))}
        </ul>
        <HeightGrip
          height={listH}
          onChange={setListH}
          min={64}
          max={640}
          reset={184}
          label="Resize the sample list"
        />
        <PanelHeader title="Populations" />
        <PopulationTree
          gates={allGates}
          counts={counts.data?.counts}
          total={counts.data?.total}
          tailored={tailored}
          missing={missing}
          selectedGate={selGate}
          selectedGates={gateSel}
          viewing={pop}
          multi={multi}
          onMulti={onMulti}
          pending={counts.pending}
          onSelectRoot={selectRoot}
          onSelectGate={selectGate}
          onDrill={drill}
          onRename={commitName}
          onDelete={(id) => (gateSel.includes(id) ? deleteGates(gateSel) : deleteGate(id))}
          onContextMenu={(id, x, y) => setMenu({ id, x, y })}
          onMove={moveGate}
          onCut={cutGate}
        />
        {boolFor ? (
          <BooleanForm
            key={boolFor.join()}
            gates={allGates}
            initial={boolFor}
            onCreate={createBoolean}
            onCancel={() => setBoolFor(null)}
          />
        ) : (
          <div className="fs-g-sideactions">
            {allGates.length > 0 && (
              <button
                type="button"
                className="fs-g-textbtn fs-g-boolbtn"
                aria-expanded={false}
                data-testid="bool-open"
                title="Make a boolean gate (AND / OR / NOT) from populations"
                onClick={() => setBoolFor(selGate ? [selGate] : [])}
              >
                <Combine size={13} /> Combine populations…
              </button>
            )}
            {allGates.length > 0 && (
              <button
                type="button"
                className="fs-g-textbtn fs-g-boolbtn"
                title="Save these gates as a preset to apply to other experiments"
                data-testid="preset-save-open"
                onClick={() => setPresetDialog('save')}
              >
                <BookmarkPlus size={13} /> Save as gating preset…
              </button>
            )}
            <button
              type="button"
              className="fs-g-textbtn fs-g-boolbtn"
              title="Add the gates of a saved gating preset, matched to this experiment's channels"
              data-testid="preset-apply-open"
              onClick={() => {
                setPresetUnder(null)
                setPresetDialog('apply')
              }}
            >
              <BookOpen size={13} /> Apply gating preset…
            </button>
          </div>
        )}
        {counts.error && !unavailable && <p className="fs-g-error fs-g-sideerr">{counts.error}</p>}
      </aside>
      {unavailable ? (
        <section className="fs-g-main" ref={setMainEl}>
          <div className="fs-empty" data-testid="gating-unavailable" role="status">
            <h2>{sample.name}</h2>
            <p className="fs-g-error">{runtimeError ?? 'This sample could not be loaded.'}</p>
            {status === 'missing' && (
              <p>
                Pick another sample from the list, or remove this sample and import its FCS file
                again in Workspace.
              </p>
            )}
          </div>
        </section>
      ) : (
        <section className="fs-g-main" ref={setMainEl}>
          <Toolbar
            backgateName={bgPop ? (group.gates[bgPop]?.name ?? null) : null}
            canBackgate={!!(selGate ?? pop)}
            onBackgate={toggleBackgate}
            tool={tool}
            onTool={setTool}
            kind={plotKind}
            onKind={setKind}
            editForSample={editSample}
            onEditForSample={setEditSample}
            canApplyToGroups={doc.groupOrder.length > 1 && (!!selGate || gateSel.length > 0)}
            onApplyToGroups={applyToAllGroups}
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
            shown={data?.points ? data.points.length / 2 : null}
            populationTotal={data ? data.total : null}
            oneDim={oneDim}
            layout={layout}
            onLayout={setLayout}
            onExportGatingMl={() => setGmlOpen(true)}
          />
          {isHist && !loadingNow && sample.nEvents > 0 && (
            <div className="fs-g-plotbar">
              <OverlayMenu
                doc={doc}
                sample={sample}
                pop={pop}
                overlay={view.overlay}
                onChange={pickOverlay}
                menuRef={overlayOpen}
              />
              {overlay && (
                <span className="fs-g-dim" data-testid="overlay-note">
                  {overlay.series.length + 1} traces. Clear the overlay to draw or edit gates.
                </span>
              )}
            </div>
          )}
          {sample.nEvents === 0 && !loadingNow ? (
            <div className="fs-g-plotwrap">
              <div className="fs-empty" data-testid="gating-no-events" role="status">
                <h2>This sample has no events</h2>
                <p>
                  {sample.name} was imported with 0 events, so there is nothing to plot or gate.
                </p>
              </div>
            </div>
          ) : gridOn && engineId && !loadingNow ? (
            <MultiPlots
              pops={multiOn ? multi.map((id) => (id === MULTI_ROOT ? null : id)) : autoPops}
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
                selectedGates: gateSelSet,
                renamingGate: renaming,
                activePop: pop,
                seedPop: multi[0] === MULTI_ROOT ? null : (multi[0] ?? null),
                ownViews: !multiOn,
                handlers: {
                  onSelect: selectOnPlot,
                  onDrill: drill,
                  onCreate: createGate,
                  onCreateQuad: createQuad,
                  onEdit: editGates,
                  onStartRename: (id) => setRenaming(id),
                  onRename: renameGate,
                  onCancelTool: () => setTool('select'),
                  onContextMenu: (id, x, y) => id && setMenu({ id, x, y }),
                  magnetic,
                  onSay: say,
                },
                onActivate: (p) => {
                  if (!multiOn) setAnchorSt({ pop: p, anchor })
                  setSelPop(p)
                  setSelGate(null)
                },
                onTransform: applyTransform,
              }}
            />
          ) : (
            <>
              <div
                className="fs-g-cellhead fs-g-singlehead"
                data-testid="single-plot-head"
                title="Plotting this population. Double-click a population in the tree to plot it."
              >
                <span className="fs-g-cellname">
                  <SignedName
                    name={pop ? populationPath(group.gates, pop).replace(/^\//, '') : 'All events'}
                  />
                </span>
                <span className="fs-g-dim fs-num">{fmtCount(countOf(pop))}</span>
                <span className="fs-g-dim fs-g-headhint">
                  Double-click a population in the tree to plot it
                </span>
              </div>
              <div className="fs-g-plotwrap">
                {loadingNow ? (
                  <LoadingPlot
                    name={sample.name}
                    x={view.x}
                    y={isHist ? null : yDim}
                    params={params}
                    fraction={loadInfo?.name === sample.name ? loadInfo.fraction : null}
                    waiting={status !== 'loading'}
                  />
                ) : overlay ? (
                  <OverlayPlot
                    doc={doc}
                    sample={sample}
                    pop={pop}
                    x={view.x}
                    xRange={xRange}
                    overlay={overlay}
                  />
                ) : (
                  <PlotSurface
                    x={view.x}
                    y={isHist ? null : yDim}
                    kind={plotKind}
                    xAxis={xAxis}
                    yAxis={yAxis}
                    data={data}
                    backgate={backgate}
                    full={full}
                    busy={busy || counts.pending}
                    error={error}
                    lacking={plotLacking(sample, pop ? missing.get(pop) : undefined, [
                      view.x.param,
                      isHist ? null : yDim.param,
                    ])}
                    notes={axisNotes(doc, sample, [
                      view.x.param,
                      ...(isHist ? [] : [yDim.param]),
                    ]).map((n) => n.text)}
                    sampleId={sample.id}
                    label={`${path} plot`}
                    onBox={onBox}
                    dotSize={dotSize}
                    contour={view.contour}
                    flat={{
                      x: isFlatParam(sample, view.x),
                      y: !isHist && isFlatParam(sample, yDim),
                    }}
                    xControl={
                      <AxisControl
                        axis="x"
                        dim={view.x}
                        params={params}
                        onPick={(n) => setAxisParam('x', n)}
                        onTransform={(t, d) => applyTransform('x', t, d)}
                        range={xAxis?.range ?? null}
                        onRange={(r) =>
                          setZooms((z) => ({
                            ...z,
                            [zk]: { xRange: r, yRange: z[zk]?.yRange ?? yRange },
                          }))
                        }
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
                        range={isHist ? null : (yAxis?.range ?? null)}
                        {...(isHist
                          ? {}
                          : {
                              onRange: (r: [number, number] | null) =>
                                setZooms((z) => ({
                                  ...z,
                                  [zk]: { xRange: z[zk]?.xRange ?? xRange, yRange: r },
                                })),
                            })}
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
                        selectedIds={gateSelSet}
                        renamingId={renaming}
                        onSelect={selectOnPlot}
                        onDrill={drill}
                        onCreate={createGate}
                        onCreateQuad={createQuad}
                        onEdit={editGates}
                        onStartRename={(id) => setRenaming(id)}
                        onRename={renameGate}
                        onCancelTool={() => setTool('select')}
                        onContextMenu={(id, x, y) => id && setMenu({ id, x, y })}
                        magnetic={magnetic}
                        median={median}
                        keyMagnetic={keyMagnetic}
                        onSay={say}
                        {...(full ? { full } : {})}
                        label={`Plot: ${view.x.param}${isHist ? ' histogram' : ` vs ${yDim.param}`}`}
                        summary={`${sample.name}, ${pop ? populationPath(group.gates, pop) : 'All events'}, ${fmtCount(countOf(pop))} events, ${view.x.param}${isHist ? ' histogram' : ` vs ${yDim.param}`}`}
                        onShowRange={(xr, yr) =>
                          setZooms((z) => ({ ...z, [zk]: { xRange: xr, yRange: yr ?? yRange } }))
                        }
                      />
                    )}
                  </PlotSurface>
                )}
              </div>
            </>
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
      )}
      {moveFor && group.gates[moveFor] && (
        <MoveToDialog
          gates={allGates}
          id={moveFor}
          onMove={(parent) => {
            setMoveFor(null)
            moveGate(moveFor, { parent })
          }}
          onClose={() => setMoveFor(null)}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.id)}
          onClose={() => setMenu(null)}
        />
      )}
      {presetDialog === 'save' && (
        <SavePresetDialog
          engine={engine}
          engineId={engineId ?? null}
          doc={doc}
          sample={sample}
          group={group}
          selGate={selGate && group.gates[selGate] ? selGate : null}
          onSaved={(p) => {
            setPresetDialog(null)
            say(
              `Saved the gating preset “${p.name}” (${p.gates.length} gate${p.gates.length === 1 ? '' : 's'})`,
            )
          }}
          onClose={() => setPresetDialog(null)}
        />
      )}
      {presetDialog === 'apply' && (
        <ApplyPresetDialog
          engine={engine}
          engineId={engineId ?? null}
          doc={doc}
          sample={sample}
          group={group}
          initialParent={presetUnder && group.gates[presetUnder] ? presetUnder : null}
          onApply={applyPresetGates}
          onClose={() => {
            setPresetDialog(null)
            setPresetUnder(null)
          }}
        />
      )}
      {gmlOpen && (
        <GatingMlDialog
          engine={engine}
          doc={doc}
          sample={sample}
          group={group}
          selGate={selGate && group.gates[selGate] ? selGate : null}
          onDone={(text) => {
            setGmlOpen(false)
            say(text)
          }}
          onClose={() => setGmlOpen(false)}
        />
      )}
      {coordsOpen && (
        <NewGateDialog
          engine={engine}
          x={view.x}
          y={isHist ? null : yDim}
          onCreate={(shape) => {
            setCoordsOpen(false)
            createGate(shape, false)
          }}
          onClose={() => setCoordsOpen(false)}
        />
      )}
    </div>
  )
}
