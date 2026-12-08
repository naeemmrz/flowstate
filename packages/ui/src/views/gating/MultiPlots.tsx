import type { Engine } from '@flowstate/engine'
import type { Dim, Gate, TransformSpec } from '@flowstate/schemas'
import {
  axisNotes,
  type GateDoc,
  type GroupDoc,
  populationPath,
  type SampleDoc,
  transformFor,
  useWorkspace,
} from '@flowstate/state'
import { useAtom } from 'jotai'
import { useCallback, useMemo, useState } from 'react'
import { formatShortcut } from '../../commands/registry'
import { AxisControl } from './AxisControl'
import { type GateTool, zoomAtom } from './atoms'
import { useBackgate } from './backgate'
import { GateLayer, type GateLayerProps } from './GateLayer'
import {
  chainGates,
  defaultView,
  derivedRange,
  fittedRange,
  fmtCount,
  gatesMissingParams,
  gatesOnPlot,
  isFlatParam,
  plotLacking,
  popKey,
  resolveView,
  unmapCommand,
  zoomKey,
} from './lib'
import { PlotSurface } from './PlotSurface'
import { fitsAxis, type PopFitRequest, useFitSamples, usePopFit } from './popFit'
import { SignedName } from './SignedName'
import { HIST_AXIS, type PlotKindLite, useAxis, useFullRange, usePlotData } from './usePlotData'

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
  | 'onSay'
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
  /** Gates picked together (two or more). */
  selectedGates?: ReadonlySet<string> | undefined
  renamingGate: string | null
  /** Population whose plot is active (null = All events). */
  activePop: string | null
  /** First selected population: its axes seed every plot that has none of its own. */
  seedPop: string | null
  /** Each plot opens on its own population's view (the default grid) instead of the seed's. */
  ownViews?: boolean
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
    () =>
      s.ownViews
        ? resolveView(doc, s.sample, s.group, pop)
        : (stored ?? { ...resolveView(doc, s.sample, s.group, s.seedPop) }),
    [stored, doc, s.sample, s.group, s.seedPop, s.ownViews, pop],
  )
  const oneDim = s.sample.params.filter((p) => p.kind !== 'time').length < 2
  const isHist = oneDim || view.kind === 'histogram' || view.y === null
  const yDim: Dim = view.y ?? defaultView(doc, s.sample, pop).y ?? view.x
  const paramRange = (name: string) => s.sample.params.find((p) => p.name === name)?.range ?? 262144
  const [zooms, setZooms] = useAtom(zoomAtom)
  const zk = zoomKey(s.group.id, pop, view.x, isHist ? null : yDim)
  const zoomed = zooms[zk]
  const chain = useMemo(() => chainGates(s.engineGates, pop), [s.engineGates, pop])
  // A population's plot opens fitted to its own events unless a range was set or zoomed to.
  const xSet = zoomed ? zoomed.xRange : view.xRange
  const ySet = zoomed ? zoomed.yRange : view.yRange
  const fitSamples = useFitSamples(doc, s.group, pop)
  const fitReq = (d: Dim, set: [number, number] | null): PopFitRequest | null =>
    pop && !set && fitsAxis(d) && fitSamples.length > 0
      ? {
          engine: s.engine,
          samples: fitSamples,
          pop,
          dim: d,
          paramRange: paramRange(d.param),
          derived: derivedRange(s.sample, d),
        }
      : null
  const fit = usePopFit([fitReq(view.x, xSet), isHist ? null : fitReq(yDim, ySet)])
  const xAxis = useAxis(
    s.engine,
    fit ? view.x : null,
    paramRange(view.x.param),
    xSet ?? fit?.[0] ?? (pop ? derivedRange(s.sample, view.x) : fittedRange(s.sample, view.x)),
  )
  const yReal = useAxis(
    s.engine,
    isHist || !fit ? null : yDim,
    paramRange(yDim.param),
    ySet ?? fit?.[1] ?? (pop ? derivedRange(s.sample, yDim) : fittedRange(s.sample, yDim)),
  )
  const yAxis = isHist ? HIST_AXIS : yReal
  const fullX = useFullRange(
    s.engine,
    view.x,
    paramRange(view.x.param),
    derivedRange(s.sample, view.x),
  )
  const fullY = useFullRange(
    s.engine,
    isHist ? null : yDim,
    paramRange(yDim.param),
    isHist ? null : derivedRange(s.sample, yDim),
  )
  const full = fullX && (isHist || fullY) ? { x: fullX, y: isHist ? null : fullY } : undefined
  const [box, setBox] = useState({ w: 360, h: 280 })
  const onBox = useCallback(
    (b: { w: number; h: number }) =>
      setBox((o) => (o.w === b.w && o.h === b.h ? o : { w: b.w, h: b.h })),
    [],
  )
  const kind: PlotKindLite = isHist ? 'histogram' : view.kind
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
  const backgate = useBackgate({
    engine: s.engine,
    engineId: s.engineId,
    compVersion: s.compVersion,
    engineGates: s.engineGates,
    gates: s.group.gates,
    gateOrder: s.group.gateOrder,
    pop,
    x: view.x,
    y: isHist ? null : yDim,
  })
  const shown = useMemo(
    () => gatesOnPlot(s.allGates, pop, { ...view, y: isHist ? null : yDim }),
    [s.allGates, pop, view, isHist, yDim],
  )
  const pick = (axis: 'x' | 'y', name: string) => {
    const dim: Dim = { param: name, transform: transformFor(doc, s.sample.id, name) }
    dispatch(
      unmapCommand(s.sample, {
        type: 'setView',
        groupId: s.group.id,
        popKey: popKey(pop),
        view:
          axis === 'x'
            ? { ...view, y: view.y ?? yDim, x: dim, xRange: null }
            : { ...view, y: dim, yRange: null },
      }),
    )
  }
  const lacking = useMemo(
    () =>
      plotLacking(s.sample, pop ? gatesMissingParams(s.allGates, s.sample).get(pop) : undefined, [
        view.x.param,
        isHist ? null : yDim.param,
      ]),
    [s.sample, s.allGates, pop, view.x.param, isHist, yDim.param],
  )
  const notes = axisNotes(doc, s.sample, [view.x.param, ...(isHist ? [] : [yDim.param])]).map(
    (n) => n.text,
  )
  const title = pop ? populationPath(s.group.gates, pop).replace(/^\//, '') : 'All events'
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
        <span className="fs-g-cellname">
          <SignedName name={title} />
        </span>
        <span className="fs-g-dim fs-num">{fmtCount(count)}</span>
      </div>
      <PlotSurface
        x={view.x}
        y={isHist ? null : yDim}
        full={full}
        kind={kind}
        xAxis={xAxis}
        yAxis={yAxis}
        data={data}
        backgate={backgate}
        busy={busy}
        error={error}
        lacking={lacking}
        notes={notes}
        sampleId={s.sample.id}
        label={`${title} plot`}
        onBox={onBox}
        fill
        dotSize={s.dotSize}
        contour={view.contour}
        flat={{ x: isFlatParam(s.sample, view.x), y: !isHist && isFlatParam(s.sample, yDim) }}
        xControl={
          <AxisControl
            axis="x"
            dim={view.x}
            params={s.sample.params}
            listenKeys={active}
            onPick={(n) => pick('x', n)}
            onTransform={(t, d) => s.onTransform('x', t, d)}
            range={xAxis?.range ?? null}
            onRange={(r) =>
              setZooms((z) => ({ ...z, [zk]: { xRange: r, yRange: z[zk]?.yRange ?? ySet } }))
            }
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
            range={isHist ? null : (yAxis?.range ?? null)}
            {...(isHist
              ? {}
              : {
                  onRange: (r: [number, number] | null) =>
                    setZooms((z) => ({ ...z, [zk]: { xRange: z[zk]?.xRange ?? xSet, yRange: r } })),
                })}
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
            // Pan moves any plot of the grid; the other tools act on the active one
            tool={active || s.tool === 'pan' ? s.tool : 'select'}
            selectedId={s.selectedGate}
            selectedIds={s.selectedGates}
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
            {...(h.onSay ? { onSay: h.onSay } : {})}
            {...(full ? { full } : {})}
            label={`Plot: ${view.x.param}${isHist ? ' histogram' : ` vs ${yDim.param}`}`}
            summary={`${s.sample.name}, ${title}, ${fmtCount(pop ? s.counts?.[pop] : s.total)} events, ${view.x.param}${isHist ? ' histogram' : ` vs ${yDim.param}`}`}
            onShowRange={(xr, yr) =>
              setZooms((z) => ({
                ...z,
                [zk]: { xRange: xr, yRange: yr ?? zoomed?.yRange ?? null },
              }))
            }
            {...(active ? {} : { testId: 'gate-hitarea-cell' })}
          />
        )}
      </PlotSurface>
    </div>
  )
}

/** Cells the grid always shows (empty ones invite adding a plot). */
const GRID_CELLS = 4

/** 2×2 grid of plots that fits the stage, one per population; more than four scroll vertically. */
export function MultiPlots({ pops, shared }: { pops: (string | null)[]; shared: Shared }) {
  const empty = Math.max(0, GRID_CELLS - pops.length)
  return (
    <div className="fs-g-multiwrap">
      <div
        className="fs-g-multi"
        data-testid="gating-multi"
        data-many={pops.length > GRID_CELLS ? '' : undefined}
      >
        {pops.map((p) => (
          <MiniPlot key={popKey(p)} s={shared} pop={p} />
        ))}
        {Array.from({ length: empty }, (_, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: empty cells are positional
            key={`empty-${i}`}
            className="fs-g-cell fs-g-cell-empty"
            data-testid="gating-multi-empty"
            data-tip={`Hold ${formatShortcut('mod')} and click a population in the Populations list (left) to plot it here`}
          >
            <span>{formatShortcut('mod')}-click a population to add it here</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export type MultiShared = Shared
