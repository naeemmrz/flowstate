import type { LayoutItem, LayoutSheet } from '@flowstate/state'
import { sheetSample, useWorkspace } from '@flowstate/state'
import { useEffect, useMemo, useRef, useState } from 'react'
import { domRaster, itemRenderKey, type RenderEnv, renderItem, renderPage } from '../../export'
import { useRuntime } from '../../runtime'

/** Render environment bound to the running engine; null until the engine is up. */
export function useRenderEnv(scale: number): RenderEnv | null {
  const engine = useRuntime((s) => s.engine)
  const engineIds = useRuntime((s) => s.engineIds)
  const compVersion = useRuntime((s) => s.compVersion)
  const doc = useWorkspace((s) => s.doc)
  return useMemo(
    () =>
      engine
        ? {
            engine,
            doc,
            engineIdOf: (id) => engineIds[id],
            compVersionOf: (id) => compVersion[id] ?? 0,
            scale,
            raster: domRaster,
          }
        : null,
    [engine, doc, engineIds, compVersion, scale],
  )
}

/** SVG markup of one item. Keeps the previous drawing visible while a new one renders. */
export function useItemSvg(
  env: RenderEnv | null,
  layout: LayoutSheet,
  item: LayoutItem,
  iter: string | null,
): { html: string; busy: boolean } {
  const [state, setState] = useState<{ key: string; html: string }>({ key: '', html: '' })
  const latest = useRef({ env, layout, item, iter })
  latest.current = { env, layout, item, iter }
  const key = env && iter ? itemRenderKey(env, layout, item, iter) : ''
  useEffect(() => {
    if (!key) return
    let live = true
    const t = setTimeout(() => {
      const { env: e, layout: l, item: it, iter: s } = latest.current
      if (!e || !s) return
      void renderItem(e, l, it, s).then((html) => live && setState({ key, html }))
    }, 40)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [key])
  return { html: state.html, busy: key !== '' && state.key !== key }
}

/** A whole page for one sample, rendered lazily (used for page thumbnails). */
export function usePageSvg(
  env: RenderEnv | null,
  layout: LayoutSheet | null,
  sampleId: string | null,
  delay = 500,
): string | null {
  const [state, setState] = useState<{ key: string; svg: string } | null>(null)
  const latest = useRef({ env, layout, sampleId })
  latest.current = { env, layout, sampleId }
  const sid = env && layout && sampleId ? sheetSample(env.doc.samples, layout, sampleId) : null
  const key =
    env && layout && sid
      ? JSON.stringify([
          layout.items.map((i) => itemRenderKey(env, layout, i, sid)),
          layout.page,
          sid,
        ])
      : ''
  useEffect(() => {
    if (!key) return
    let live = true
    const t = setTimeout(() => {
      const { env: e, layout: l, sampleId: s } = latest.current
      if (!e || !l || !s) return
      void renderPage(e, l, s).then((p) => live && setState({ key, svg: p.svg }))
    }, delay)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [key, delay])
  return state && state.key === key ? state.svg : null
}
