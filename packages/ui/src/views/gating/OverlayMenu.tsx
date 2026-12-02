import type { Dim } from '@flowstate/schemas'
import {
  gatePath,
  type HistNorm,
  type LayoutOverlayItem,
  layoutSheet,
  newLayout,
  type OverlaySeries,
  type PlotOverlay,
  resolveIn,
  type SampleDoc,
  type WorkspaceDoc,
} from '@flowstate/state'
import { ChevronDown, Layers } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useMenu } from '../../design-system/components'
import { MAX_SERIES, SERIES_COLORS } from '../layout/palette'
import { useItemSvg, useRenderEnv } from '../layout/useRender'

const NORMS: { v: HistNorm; label: string }[] = [
  { v: 'max', label: 'Normalised to mode' },
  { v: 'total', label: '% of events' },
  { v: 'count', label: 'Counts' },
]

/** The colour of the n-th trace (0 is the plotted population itself). */
export const traceColor = (n: number): string => SERIES_COLORS[n % SERIES_COLORS.length] as string

const same = (a: OverlaySeries, sample: string | null, population: string | null) =>
  a.sample === sample && a.population === population

/** Overlay menu in the plot header: pick other samples or populations to draw on the same axes. */
export function OverlayMenu({
  doc,
  sample,
  pop,
  overlay,
  onChange,
  menuRef,
}: {
  doc: WorkspaceDoc
  sample: SampleDoc
  pop: string | null
  overlay: PlotOverlay | undefined
  onChange: (o: PlotOverlay | undefined) => void
  /** Lets the palette command open the menu. */
  menuRef?: { current: (() => void) | null }
}) {
  const menu = useMenu()
  const group = doc.groups[sample.groupId]
  const series = overlay?.series ?? []
  useEffect(() => {
    if (!menuRef) return
    menuRef.current = () => menu.setOpen(true)
    return () => {
      menuRef.current = null
    }
  }, [menuRef, menu.setOpen])
  if (!group) return null
  const samples = doc.sampleOrder.filter(
    (id) => id !== sample.id && doc.samples[id]?.groupId === group.id,
  )
  // Samples of other groups, by group: the same population is found there by its name path.
  const others = (doc.groupOrder ?? [])
    .filter((gid) => gid !== group.id && doc.groups[gid])
    .map((gid) => ({
      gid,
      ok: resolveIn(doc, group.id, pop, null, gid).ok,
      ids: doc.sampleOrder.filter((id) => doc.samples[id]?.groupId === gid),
    }))
    .filter((o) => o.ids.length > 0)
  const path = gatePath(group.gates, pop)
  const popName = pop ? (group.gates[pop]?.name ?? '') : 'All events'
  const pops: (string | null)[] = [null, ...group.gateOrder.filter((id) => group.gates[id])].filter(
    (id) => id !== pop,
  )
  const push = (next: OverlaySeries[], norm = overlay?.norm) =>
    onChange(next.length === 0 ? undefined : { series: next, norm: norm ?? null })
  const toggle = (sampleId: string | null, population: string | null) => {
    const i = series.findIndex((s) => same(s, sampleId, population))
    if (i >= 0) return push(series.filter((_, k) => k !== i))
    if (series.length + 1 >= MAX_SERIES) return
    push([
      ...series,
      {
        sample: sampleId,
        population,
        color: traceColor(series.length + 1),
        label: null,
        ...(population ? { path: gatePath(group.gates, population) } : {}),
      },
    ])
  }
  return (
    <div className="fs-g-more">
      <button
        type="button"
        className="fs-g-textbtn fs-g-morebtn"
        {...menu.buttonProps}
        data-testid="overlay-open"
        title="Draw other samples or populations on this histogram"
        onClick={() => menu.setOpen((o) => !o)}
      >
        <Layers size={13} /> Overlay…
        {series.length > 0 ? ` (${series.length + 1})` : ''} <ChevronDown size={13} />
      </button>
      {menu.open && (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: menuProps sets role="menu"
        <div className="fs-g-menu fs-g-ovmenu" {...menu.menuProps} aria-label="Overlay">
          {samples.length > 0 && (
            <div className="fs-g-menuhead">
              {others.length > 0 ? `${group.name} (same population)` : 'Samples (same population)'}
            </div>
          )}
          {samples.map((id) => {
            const i = series.findIndex((s) => same(s, id, pop))
            return (
              <button
                key={id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={i >= 0}
                data-testid={`overlay-sample-${doc.samples[id]?.name}`}
                onClick={() => toggle(id, pop)}
              >
                <span
                  className="fs-g-ovdot"
                  style={{ background: i >= 0 ? (series[i]?.color ?? '') : 'transparent' }}
                />
                {doc.samples[id]?.name}
              </button>
            )
          })}
          {others.map((o) => (
            <Fragment key={o.gid}>
              <div className="fs-g-menuhead">{doc.groups[o.gid]?.name} (same population)</div>
              {o.ids.map((id) => {
                const i = series.findIndex((s) => same(s, id, pop))
                return (
                  <button
                    key={id}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={i >= 0}
                    disabled={!o.ok}
                    title={
                      o.ok
                        ? undefined
                        : `No population ${path.length ? `/${path.join('/')}` : popName} in group ${doc.groups[o.gid]?.name ?? ''}`
                    }
                    data-testid={`overlay-sample-${doc.samples[id]?.name}`}
                    onClick={() => toggle(id, pop)}
                  >
                    <span
                      className="fs-g-ovdot"
                      style={{ background: i >= 0 ? (series[i]?.color ?? '') : 'transparent' }}
                    />
                    {doc.samples[id]?.name}
                  </button>
                )
              })}
            </Fragment>
          ))}
          {pops.length > 0 && <div className="fs-g-menuhead">Populations of this sample</div>}
          {pops.map((id) => {
            const i = series.findIndex((s) => same(s, null, id))
            return (
              <button
                key={id ?? 'root'}
                type="button"
                role="menuitemcheckbox"
                aria-checked={i >= 0}
                data-testid={`overlay-pop-${id ? group.gates[id]?.name : 'All events'}`}
                onClick={() => toggle(null, id)}
              >
                <span
                  className="fs-g-ovdot"
                  style={{ background: i >= 0 ? (series[i]?.color ?? '') : 'transparent' }}
                />
                {id ? group.gates[id]?.name : 'All events'}
              </button>
            )
          })}
          {samples.length === 0 && others.length === 0 && pops.length === 0 && (
            <div className="fs-g-menuhead">No other samples or populations to overlay</div>
          )}
          <div className="fs-g-menuhead">Scale</div>
          {NORMS.map((n) => (
            <button
              key={n.v}
              type="button"
              role="menuitemradio"
              aria-checked={(overlay?.norm ?? 'max') === n.v}
              onClick={() => series.length > 0 && push(series, n.v)}
            >
              {n.label}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            disabled={series.length === 0}
            data-testid="overlay-clear"
            onClick={() => {
              menu.close()
              onChange(undefined)
            }}
          >
            Clear overlay
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * The overlaid histogram: the layout editor's overlay item, drawn by the layout renderer (so the
 * Gating view and a layout page show the same picture).
 */
export function OverlayPlot({
  doc,
  sample,
  pop,
  x,
  xRange,
  overlay,
}: {
  doc: WorkspaceDoc
  sample: SampleDoc
  pop: string | null
  x: Dim
  xRange: [number, number] | null
  overlay: PlotOverlay
}) {
  const env = useRenderEnv(2)
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 640, h: 400 })
  useEffect(() => {
    const el = host.current
    if (!el) return
    const measure = () =>
      setSize({ w: Math.max(200, el.clientWidth), h: Math.max(150, el.clientHeight) })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // The layout renderer draws in points: a smaller page scaled up keeps the text readable.
  const k = 1.5
  const w = Math.round(size.w / k)
  const h = Math.round(size.h / k)
  const sheet = useMemo(() => {
    const base = newLayout('gating-overlay', 'Overlay', sample.groupId)
    return layoutSheet(base)
  }, [sample.groupId])
  const item = useMemo<LayoutOverlayItem>(
    () => ({
      id: 'gating-overlay-item',
      kind: 'overlay',
      x: 0,
      y: 0,
      w,
      h,
      x_dim: x,
      xRange,
      title: null,
      legend: 'inside',
      histNorm: overlay.norm ?? 'max',
      series: [
        {
          sample: sample.id,
          population: pop,
          color: traceColor(0),
          label:
            sample.name === ''
              ? null
              : `${sample.name}: ${pop ? (doc.groups[sample.groupId]?.gates[pop]?.name ?? '') : 'All events'}`,
        },
        ...overlay.series.map((s) => ({
          ...s,
          sample: s.sample ?? sample.id,
          label:
            s.label ??
            `${doc.samples[s.sample ?? sample.id]?.name ?? ''}: ${s.population ? (doc.groups[sample.groupId]?.gates[s.population]?.name ?? '') : 'All events'}`,
        })),
      ],
    }),
    [w, h, x, xRange, overlay, sample, pop, doc],
  )
  const { html, busy } = useItemSvg(env, sheet, item, sample.id)
  return (
    <div className="fs-g-ovplot" ref={host} data-testid="overlay-plot" aria-busy={busy}>
      <svg
        width={size.w}
        height={size.h}
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={`Overlay histogram of ${x.param}, ${overlay.series.length + 1} traces`}
        opacity={busy ? 0.55 : 1}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: markup comes from our own renderer, which escapes every user string
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}
