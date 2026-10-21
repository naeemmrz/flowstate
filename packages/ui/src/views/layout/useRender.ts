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

// Main-canvas renders in flight. Page thumbnails wait for these so the page being edited draws first.
let mainPending = 0
const idleWaiters = new Set<() => void>()
const mainStart = () => {
  mainPending++
}
const mainEnd = () => {
  mainPending = Math.max(0, mainPending - 1)
  if (mainPending === 0) {
    for (const w of idleWaiters) w()
    idleWaiters.clear()
  }
}
const whenMainIdle = (): Promise<void> =>
  mainPending === 0 ? Promise.resolve() : new Promise((r) => idleWaiters.add(r))

// Thumbnails render one at a time, after the main page.
let thumbChain: Promise<void> = Promise.resolve()
const enqueueThumb = (job: () => Promise<void>) => {
  thumbChain = thumbChain.then(job, job)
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
    let open = true
    mainStart()
    const finish = () => {
      if (open) mainEnd()
      open = false
    }
    const t = setTimeout(() => {
      const { env: e, layout: l, item: it, iter: s } = latest.current
      if (!e || !s) return finish()
      void renderItem(e, l, it, s)
        .then((html) => live && setState({ key, html }))
        .finally(finish)
    }, 40)
    return () => {
      live = false
      clearTimeout(t)
      finish()
    }
  }, [key])
  return { html: state.html, busy: key !== '' && state.key !== key }
}

/**
 * A whole page for one sample, for page thumbnails. Renders only while `visible`, `delay` ms after
 * the last change, one thumbnail at a time and after the main page; the previous drawing stays
 * until the new one is ready.
 */
export function usePageSvg(
  env: RenderEnv | null,
  layout: LayoutSheet | null,
  sampleId: string | null,
  delay = 500,
  visible = true,
): { svg: string | null; stale: boolean } {
  const [state, setState] = useState<{ key: string; svg: string } | null>(null)
  const latest = useRef({ env, layout, sampleId })
  latest.current = { env, layout, sampleId }
  const sid = env && layout && sampleId ? sheetSample(env.doc.samples, layout, sampleId) : null
  const key = useMemo(
    () =>
      visible && env && layout && sid
        ? JSON.stringify([
            layout.items.map((i) => [i.x, i.y, itemRenderKey(env, layout, i, sid)]),
            layout.page,
            sid,
          ])
        : '',
    [visible, env, layout, sid],
  )
  useEffect(() => {
    if (!key) return
    let live = true
    const t = setTimeout(
      () =>
        enqueueThumb(async () => {
          if (!live) return
          await whenMainIdle()
          const { env: e, layout: l, sampleId: s } = latest.current
          if (!live || !e || !l || !s) return
          const p = await renderPage(e, l, s)
          if (live) setState({ key, svg: p.svg })
        }),
      delay,
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [key, delay])
  return { svg: state?.svg ?? null, stale: !!key && state?.key !== key }
}
