import type { Engine } from '@flowstate/engine'
import type { Dim, Gate, TransformSpec } from '@flowstate/schemas'
import {
  type GateDoc,
  type GroupDoc,
  populationPath,
  type SampleDoc,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useAtomValue } from 'jotai'
import { useCallback, useMemo, useState } from 'react'
import { AxisControl } from './AxisControl'
import { type GateTool, zoomAtom } from './atoms'
import { GateLayer, type GateLayerProps } from './GateLayer'
import {
  chainGates,
  defaultView,
  fittedRange,
  fmtCount,
  gatesOnPlot,
  popKey,
  resolveView,
  zoomKey,
} from './lib'
import { PlotSurface } from './PlotSurface'
import { HIST_AXIS, type PlotKindLite, useAxis, usePlotData } from './usePlotData'

const clampBins = (n: number) => Math.min(512, Math.max(96, Math.round(n / 32) * 32))

/** Handlers of the active plot (the one the tool, inspector and keyboard act on). */
export type ActiveHandlers = Pick<
  GateLayerProps,
  | 'onSelect'
  | 'onDrill'
  | 'onCreate'
  | 'onCreateQuad'
  | 'onEdit'
  | 'onStartRename'
  | 'onRename'
  | 'onCancelTool'
  | 'onContextMenu'
  | 'magnetic'
>

interface Shared {
  engine: Engine
  engineId: string
  sample: SampleDoc
  group: GroupDoc
  compVersion: number
  allGates: GateDoc[]
  engineGates: Gate[]
  tailored: ReadonlySet<string>
  counts: Record<string, number> | undefined
  total: number | undefined
  maxPoints: number
  dotSize: number
  tool: GateTool
  selectedGate: string | null
  renamingGate: string | null
  /** Population whose plot is active (null = All events). */
  activePop: string | null
  /** First selected population: its axes seed every plot that has none of its own. */
  seedPop: string | null
  handlers: ActiveHandlers
  onActivate: (pop: string | null) => void
  onTransform: (axis: 'x' | 'y', t: TransformSpec, asDefault: boolean) => void
}

const noop = () => undefined

function MiniPlot({ s, pop }: { s: Shared; pop: string | null }) {
  const doc = useWorkspace((st) => st.doc)
  const dispatch = useWorkspace((st) => st.dispatch)
  const active = s.activePop === pop
  const stored = s.group.views[popKey(pop)]
  const view = useMemo(
    () => stored ?? { ...resolveView(doc, s.sample, s.group, s.seedPop) },
    [stored, doc, s.sample, s.group, s.seedPop],
  )
  const isHist = view.kind === 'histogram' || view.y === null
  const yDim: Dim = view.y ?? defaultView(doc, s.sample, pop).y ?? view.x
  const paramRange = (name: string) => s.sample.params.find((p) => p.name === name)?.range ?? 262144
  const zoomed = useAtomValue(zoomAtom)[zoomKey(s.group.id, pop, view.x, isHist ? null : yDim)]
  const xAxis = useAxis(
    s.engine,
    view.x,
    paramRange(view.x.param),
    (zoomed ? zoomed.xRange : view.xRange) ?? fittedRange(s.sample, view.x),
  )
  const yReal = useAxis(
    s.engine,
    isHist ? null : yDim,
    paramRange(yDim.param),
    (zoomed ? zoomed.yRange : view.yRange) ?? fittedRange(s.sample, yDim),
  )
  const yAxis = isHist ? HIST_AXIS : yReal
  const [box, setBox] = useState({ w: 360, h: 280 })
  const onBox = useCallback(
    (b: { w: number; h: number }) =>
      setBox((o) => (o.w === b.w && o.h === b.h ? o : { w: b.w, h: b.h })),
    [],
  )
  const kind: PlotKindLite = isHist ? 'histogram' : view.kind
  const chain = useMemo(() => chainGates(s.engineGates, pop), [s.engineGates, pop])
  const { data, busy, error } = usePlotData(
    xAxis && yAxis
      ? {
          engine: s.engine,
          engineId: s.engineId,
          x: view.x,
          y: isHist ? null : yDim,
          kind,
          xr: xAxis.range,
          yr: yAxis.range,
          gates: chain,
          population: pop,
          compVersion: s.compVersion,
          bins: [clampBins(box.w / 2), clampBins(box.h / 2)],
          maxPoints: s.maxPoints,
        }
      : null,
  )
  const shown = useMemo(
    () => gatesOnPlot(s.allGates, pop, { ...view, y: isHist ? null : yDim }),
    [s.allGates, pop, view, isHist, yDim],
  )
  const pick = (axis: 'x' | 'y', name: string) => {
    const dim: Dim = { param: name, transform: transformFor(doc, s.sample.id, name) }
    dispatch({
      type: 'setView',
      groupId: s.group.id,
      popKey: popKey(pop),
      view:
        axis === 'x'
          ? { ...view, y: view.y ?? yDim, x: dim, xRange: null }
          : { ...view, y: dim, yRange: null },
    })
  }
  const title = pop ? populationPath(s.group.gates, pop) : 'All events'
  const count = pop ? s.counts?.[pop] : s.total
  const h = s.handlers
  return (
    <div
      className="fs-g-cell"
      data-active={active ? '' : undefined}
      data-testid="gating-multi-cell"
      // Interacting with a plot makes it the active one before the click lands.
      onPointerDownCapture={() => {
        if (!active) s.onActivate(pop)
      }}
    >
      <div className="fs-g-cellhead" title={title}>
        <span className="fs-g-cellname">{title}</span>
        <span className="fs-g-dim fs-num">{fmtCount(count)}</span>
      </div>
      <PlotSurface
        x={view.x}
        y={isHist ? null : yDim}
        kind={kind}
        xAxis={xAxis}
        yAxis={yAxis}
        data={data}
        busy={busy}
        error={error}
        label={`${title} plot`}
        onBox={onBox}
        dotSize={s.dotSize}
        xControl={
          <AxisControl
            axis="x"
            dim={view.x}
            params={s.sample.params}
            listenKeys={active}
            onPick={(n) => pick('x', n)}
            onTransform={(t, d) => s.onTransform('x', t, d)}
          />
        }
        yControl={
          <AxisControl
            axis="y"
            dim={yDim}
            params={s.sample.params}
            listenKeys={active}
            {...(isHist ? { fixedLabel: '% of max' } : {})}
            onPick={(n) => pick('y', n)}
            onTransform={(t, d) => s.onTransform('y', t, d)}
          />
        }
      >
        {(m, host) => (
          <GateLayer
            m={m}
            host={host}
            histogram={isHist}
            gates={shown}
            tailored={s.tailored}
            counts={s.counts}
            total={s.total}
            parentCount={pop ? s.counts?.[pop] : s.total}
            tool={active ? s.tool : 'select'}
            selectedId={s.selectedGate}
            renamingId={s.renamingGate}
            onSelect={h.onSelect}
            onDrill={h.onDrill}
            onCreate={active ? h.onCreate : noop}
            onCreateQuad={active ? h.onCreateQuad : noop}
            onEdit={h.onEdit}
            onStartRename={h.onStartRename}
            onRename={h.onRename}
            onCancelTool={h.onCancelTool}
            onContextMenu={h.onContextMenu}
            magnetic={active ? h.magnetic : () => null}
          />
        )}
      </PlotSurface>
    </div>
  )
}

/** 2×2 grid of plots, one per selected population; more than four scroll vertically. */
export function MultiPlots({ pops, shared }: { pops: (string | null)[]; shared: Shared }) {
  return (
    <div className="fs-g-multiwrap">
      <div className="fs-g-multi" data-testid="gating-multi">
        {pops.map((p) => (
          <MiniPlot key={popKey(p)} s={shared} pop={p} />
        ))}
      </div>
    </div>
  )
}

export type MultiShared = Shared
