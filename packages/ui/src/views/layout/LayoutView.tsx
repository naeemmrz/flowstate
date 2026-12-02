import { type LayoutDoc, pageDims, scopeSamples, useWorkspace } from '@flowstate/state'
import { getDefaultStore, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { FilePlus2, LayoutTemplate, Network } from 'lucide-react'
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react'
import { commands } from '../../commands/registry'
import { EmptyState } from '../../design-system/components'
import { selectedPopAtom, selectedSampleAtom, viewAtom } from '../../shell/atoms'
import { PanelResizer } from '../../shell/PanelResizer'
import {
  addPageForSample,
  addPlotGrid,
  arrangeItems,
  duplicateItems,
  hasCopiedItems,
  nudgeItems,
  pasteItems,
  removeItems,
  resizeSelection,
  runExport,
} from './actions'
import {
  activeLayoutAtom,
  activePageAtom,
  exportStateAtom,
  iterSampleAtom,
  LAYOUT_VIEW_KEY,
  layoutSelectionAtom,
  type SavedLayoutView,
  store,
  stored,
  strategyOpenAtom,
  zoomAtom,
} from './atoms'
import { focusAfterRemoval, layoutFromPlot } from './items'
import './layout.css'
import { modalOpen } from '../../shell/useShortcuts'
import { copyItemsWithImage } from './copyImage'
import { PageCanvas } from './PageCanvas'
import { PagesPanel } from './PagesPanel'
import { Sidebar } from './Sidebar'
import { StrategyDialog } from './StrategyDialog'
import { LayoutToolbar } from './Toolbar'
import { useActive } from './useActive'
import { useRenderEnv } from './useRender'

const PAGES_W_KEY = 'fs.layout.pagesWidth'
const PAGES_W_DEFAULT = 150

function readWidth(): number {
  try {
    const v = Number(localStorage.getItem(PAGES_W_KEY))
    return Number.isFinite(v) && localStorage.getItem(PAGES_W_KEY) !== null ? v : PAGES_W_DEFAULT
  } catch {
    return PAGES_W_DEFAULT
  }
}

export function LayoutView() {
  const doc = useWorkspace((s) => s.doc)
  const dispatch = useWorkspace((s) => s.dispatch)
  const setView = useSetAtom(viewAtom)
  const setActiveId = useSetAtom(activeLayoutAtom)
  const setPageId = useSetAtom(activePageAtom)
  const [selection, setSelection] = useAtom(layoutSelectionAtom)
  const setIter = useSetAtom(iterSampleAtom)
  const [zoom, setZoom] = useAtom(zoomAtom)
  const scroller = useRef<HTMLElement>(null)
  const focusCanvas = useRef(false)
  const [live, setLive] = useState('')
  const setExp = useSetAtom(exportStateAtom)
  const setStrategy = useSetAtom(strategyOpenAtom)
  const selSample = useAtomValue(selectedSampleAtom)
  const selPop = useAtomValue(selectedPopAtom)
  const env = useRenderEnv(2)
  const thumbEnv = useRenderEnv(0.5)

  const { layout, doc: full, sampleIds, pinned, repeat, iter, sample } = useActive()
  // The page and sample shown come back after a reload or reopening the project.
  const activeNow = useAtomValue(activeLayoutAtom)
  const restored = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the editor first opens
  useEffect(() => {
    if (restored.current) return
    restored.current = true
    if (activeNow) return
    const v = stored<SavedLayoutView>(LAYOUT_VIEW_KEY, {})
    const l = v.layout ? doc.layouts[v.layout] : undefined
    if (!l) return
    const at = v.at?.[l.id]
    setActiveId(l.id)
    if (at?.page && l.pages.some((p) => p.id === at.page)) setPageId(at.page)
    if (at?.sample && doc.samples[at.sample]) setIter(at.sample)
  }, [])
  const pageIdNow = layout?.pageId ?? null
  useEffect(() => {
    if (!full) return
    const v = stored<SavedLayoutView>(LAYOUT_VIEW_KEY, {})
    store(LAYOUT_VIEW_KEY, {
      layout: full.id,
      at: { ...v.at, [full.id]: { page: pageIdNow, sample: repeat } },
    })
  }, [full, pageIdNow, repeat])
  const [pagesW, setPagesW] = useState(() => readWidth())
  const changePagesW = (w: number) => {
    setPagesW(w)
    try {
      localStorage.setItem(PAGES_W_KEY, String(w))
    } catch {
      // storage unavailable: the width just isn't remembered
    }
  }

  const pageW = layout ? pageDims(layout.page).width : 0
  const layoutId = layout?.id ?? null
  /** The zoom the last Fit chose; while the zoom still equals it, resizing the canvas fits again. */
  const fitted = useRef<number | null>(null)
  const fitToWidth = useCallback(() => {
    const el = scroller.current
    if (!el || pageW <= 0) return
    const cs = getComputedStyle(el)
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) + 8
    const z = Math.min(1.5, Math.max(0.3, +((el.clientWidth - pad) / pageW).toFixed(2)))
    fitted.current = z
    setZoom(z)
  }, [pageW, setZoom])
  // biome-ignore lint/correctness/useExhaustiveDependencies: fitToWidth once per layout, not on every page-size edit
  useEffect(() => {
    if (layoutId) fitToWidth()
  }, [layoutId])

  // Ctrl/Cmd + / - / 0 and Ctrl+wheel zoom the page instead of the browser.
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  // A page that was fitted keeps filling the canvas when the window or a side panel changes width.
  useEffect(() => {
    const el = scroller.current
    if (!el || !layoutId || typeof ResizeObserver === 'undefined') return
    let width = el.clientWidth
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      if (fitted.current !== null && zoomRef.current === fitted.current) fitToWidth()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [layoutId, fitToWidth])
  // biome-ignore lint/correctness/useExhaustiveDependencies: zoom handlers read the live value through a ref
  useEffect(() => {
    const clamp = (z: number) => Math.min(4, Math.max(0.2, +z.toFixed(2)))
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || modalOpen()) return
      if (e.key === '+' || e.key === '=') setZoom(clamp(zoomRef.current * 1.15))
      else if (e.key === '-' || e.key === '_') setZoom(clamp(zoomRef.current / 1.15))
      else if (e.key === '0') fitToWidth()
      else return
      e.preventDefault()
    }
    const el = scroller.current
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      setZoom(clamp(zoomRef.current * Math.exp(-e.deltaY / 400)))
    }
    window.addEventListener('keydown', onKey, true)
    el?.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      window.removeEventListener('keydown', onKey, true)
      el?.removeEventListener('wheel', onWheel)
    }
  }, [layoutId, setZoom, fitToWidth])

  // Opening the editor shows the sample selected in Gating, in a layout that covers its group.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the view opens
  useEffect(() => {
    if (!selSample || !doc.samples[selSample]) return
    const covers = (l: LayoutDoc | undefined) =>
      !!l && scopeSamples(doc, l.groupId, l.scope).includes(selSample)
    if (full && !covers(full)) {
      const other = doc.layoutOrder.map((id) => doc.layouts[id]).find(covers)
      if (other) {
        setActiveId(other.id)
        setPageId(null)
      }
    }
    setIter(selSample)
  }, [])

  // Selection never outlives the items it points at.
  useEffect(() => {
    if (!layout) return
    const ids = new Set(layout.items.map((i) => i.id))
    if (selection.some((s) => !ids.has(s))) setSelection(selection.filter((s) => ids.has(s)))
  }, [layout, selection, setSelection])

  /**
   * Show another sample. A repeating page just draws it; a pinned page opens the page pinned to
   * that sample, creating one (a copy of this page) when there is none. A pinned page is never
   * re-pinned from here.
   */
  const showSample = (id: string) => {
    const { layout: l, full: f, pinned: p, sampleIds: ids } = S.current
    if (!l || !f || !p) {
      setIter(id)
      return
    }
    if (id === p) return
    const other = f.pages.find((pg) => pg.sample === id)
    const target = other?.id ?? (l.pageId ? addPageForSample(f, l.pageId, p, id, ids) : null)
    if (!target) return
    if (target !== l.pageId) setSelection([])
    setPageId(target)
  }

  const S = useRef({ layout, full, selection, iter, env, sampleIds, pinned, showSample })
  S.current = { layout, full, selection, iter, env, sampleIds, pinned, showSample }

  useEffect(() => {
    const need = () => !!S.current.layout && S.current.selection.length > 0
    // Copy and paste of items leave text fields and selected text to the browser.
    const free = () => {
      const a = document.activeElement
      const typing =
        a instanceof HTMLElement &&
        (a.isContentEditable ||
          /^(TEXTAREA|SELECT)$/.test(a.tagName) ||
          (a instanceof HTMLInputElement && !/^(checkbox|radio|button|range|color)$/.test(a.type)))
      return !typing && (window.getSelection?.()?.toString() ?? '') === ''
    }
    const nudge = (dx: number, dy: number) => () => {
      const { layout: l, selection: sel } = S.current
      if (l) nudgeItems(l, sel, dx, dy)
    }
    const exp = (kind: Parameters<typeof runExport>[0], title: string) => ({
      id: `layout.export.${kind}`,
      title,
      group: 'Layout' as const,
      when: () => !!S.current.layout && !!S.current.env && !!S.current.iter,
      run: () => {
        const { layout: l, full: f, env: e, iter: i, sampleIds: ids } = S.current
        if (l && f && e && i) void runExport(kind, e, l, f, i, ids, setExp)
      },
    })
    return commands.registerAll([
      {
        id: 'layout.arrange',
        title: 'Layout: tidy the plots into a grid',
        group: 'Layout',
        when: () => !!S.current.layout,
        run: () => {
          const { layout: l } = S.current
          if (l) arrangeItems(l)
        },
      },
      {
        id: 'layout.addGrid',
        title: 'Layout: add 2x2 plots of the selected population',
        group: 'Layout',
        when: () => !!S.current.layout,
        run: () => {
          const { layout: l, iter: i } = S.current
          const d = useWorkspace.getState().doc
          const smp = i ? d.samples[i] : undefined
          const pop = getDefaultStore().get(selectedPopAtom)
          if (l && smp)
            setSelection(
              addPlotGrid(l, d, smp, pop && d.groups[l.groupId]?.gates[pop] ? pop : null),
            )
        },
      },
      {
        id: 'layout.duplicate',
        title: 'Duplicate selected layout items',
        group: 'Layout',
        shortcut: 'mod+d',
        when: need,
        run: () => {
          const { layout: l, selection: sel } = S.current
          if (l) setSelection(duplicateItems(l, sel))
        },
      },
      {
        id: 'layout.copy',
        title: 'Copy selected layout items',
        group: 'Layout',
        shortcut: 'mod+c',
        when: () => need() && free(),
        run: () => {
          const { layout: l, selection: sel, env: e, iter: i } = S.current
          if (l) copyItemsWithImage(l, sel, e, i)
        },
      },
      {
        id: 'layout.cut',
        title: 'Cut selected layout items',
        group: 'Layout',
        shortcut: 'mod+x',
        when: () => need() && free(),
        run: () => {
          const { layout: l, selection: sel, env: e, iter: i } = S.current
          if (l && copyItemsWithImage(l, sel, e, i) > 0) removeItems(l, sel)
        },
      },
      {
        id: 'layout.paste',
        title: 'Paste layout items',
        group: 'Layout',
        shortcut: 'mod+v',
        when: () => !!S.current.layout && hasCopiedItems() && free(),
        run: () => {
          const { layout: l } = S.current
          if (l) setSelection(pasteItems(l))
        },
      },
      {
        id: 'layout.selectAll',
        title: 'Select all layout items',
        group: 'Layout',
        shortcut: 'mod+a',
        when: () => !!S.current.layout && free(),
        run: () => setSelection((S.current.layout?.items ?? []).map((i) => i.id)),
      },
      ...(['delete', 'backspace'] as const).map((k) => ({
        id: `layout.delete.${k}`,
        title: 'Delete selected layout items',
        group: 'Layout' as const,
        shortcut: k,
        when: need,
        run: () => {
          const { layout: l, selection: sel } = S.current
          if (!l) return
          // Deleting the focused item moves focus to the next one (or the page) and says so.
          const fromItem = !!document.activeElement?.closest('.fs-lay-item')
          const next = focusAfterRemoval(l.items, sel)
          const gone = l.items.filter((i) => sel.includes(i.id))
          removeItems(l, sel)
          setLive(
            `Deleted ${gone.length === 1 ? `${gone[0]?.kind} item` : `${gone.length} items`}${next ? '' : '; no items left on the page'}`,
          )
          if (!fromItem) return
          if (next) setSelection([next])
          requestAnimationFrame(() => {
            const el = next
              ? scroller.current?.querySelector<HTMLElement>(`[data-item="${next}"]`)
              : null
            ;(el ?? scroller.current)?.focus({ preventScroll: !el })
          })
        },
      })),
      ...(
        [
          ['arrowleft', -1, 0],
          ['arrowright', 1, 0],
          ['arrowup', 0, -1],
          ['arrowdown', 0, 1],
        ] as const
      ).flatMap(([k, dx, dy]) => [
        {
          id: `layout.nudge.${k}`,
          title: `Nudge selection ${k.replace('arrow', '')}`,
          group: 'Layout' as const,
          shortcut: k,
          when: need,
          run: nudge(dx, dy),
        },
        {
          id: `layout.nudge10.${k}`,
          title: `Nudge selection ${k.replace('arrow', '')} by 10`,
          group: 'Layout' as const,
          shortcut: `shift+${k}`,
          when: need,
          run: nudge(dx * 10, dy * 10),
        },
        // Ctrl+Alt+arrow resizes the selection (as a group) about its top-left corner.
        ...[1, 10].map((n) => ({
          id: `layout.resize${n}.${k}`,
          title: `Resize selection: ${dx ? (dx > 0 ? 'wider' : 'narrower') : dy > 0 ? 'taller' : 'shorter'} by ${n} pt`,
          group: 'Layout' as const,
          shortcut: `mod+alt+${n === 10 ? 'shift+' : ''}${k}`,
          when: need,
          run: () => {
            const { layout: l, selection: sel } = S.current
            if (l) resizeSelection(l, sel, dx * n, dy * n)
          },
        })),
      ]),
      {
        id: 'layout.sample.prev',
        title: 'Layout: previous sample',
        group: 'Layout',
        shortcut: 'mod+[',
        when: () => S.current.sampleIds.length > 1,
        run: () => step(-1),
      },
      {
        id: 'layout.sample.next',
        title: 'Layout: next sample',
        group: 'Layout',
        shortcut: 'mod+]',
        when: () => S.current.sampleIds.length > 1,
        run: () => step(1),
      },
      exp('pdf', 'Layout: export all pages as PDF'),
      exp('svg', 'Layout: export page as SVG'),
      exp('png', 'Layout: export page as PNG'),
      exp('pdf-all', 'Layout: export all pages and samples as one PDF'),
      exp('png-all', 'Layout: export all pages and samples as PNG zip'),
      exp('pdf-each', 'Layout: export one PDF per sample with a header block (zip)'),
    ])
    function step(d: number) {
      const { sampleIds: ids, iter: cur, showSample: show } = S.current
      if (!cur || ids.length === 0) return
      show(ids[(ids.indexOf(cur) + d + ids.length) % ids.length] as string)
    }
  }, [setSelection, setExp])

  const createFromGating = () => {
    const s = (selSample && doc.samples[selSample]) || doc.samples[doc.sampleOrder[0] ?? '']
    if (!s) return
    const l = layoutFromPlot(
      doc,
      s,
      selPop && doc.groups[s.groupId]?.gates[selPop] ? selPop : null,
      `Layout ${doc.layoutOrder.length + 1}`,
    )
    dispatch({ type: 'addLayout', layout: l })
    setActiveId(l.id)
    setPageId(null)
    setIter(s.id)
    setSelection([])
    focusCanvas.current = true
  }
  const createRef = useRef(createFromGating)
  createRef.current = createFromGating
  useEffect(
    () =>
      commands.registerAll([
        {
          id: 'layout.create',
          title: 'Create layout from current gating plot',
          group: 'Layout',
          when: () => useWorkspace.getState().doc.sampleOrder.length > 0,
          run: () => createRef.current(),
        },
        {
          id: 'layout.strategy',
          title: 'Gating strategy page…',
          group: 'Layout',
          when: () => useWorkspace.getState().doc.sampleOrder.length > 0,
          run: () => setStrategy(true),
        },
      ]),
    [setStrategy],
  )
  // After creating a layout, keyboard focus goes to its page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the active layout changes
  useEffect(() => {
    if (focusCanvas.current && scroller.current) {
      focusCanvas.current = false
      scroller.current.focus()
    }
  }, [layout?.id, iter])

  useEffect(
    () =>
      commands.register({
        id: 'layout.strategy',
        title: 'Gating strategy: add a page of the gating hierarchy',
        group: 'Layout',
        when: () => useWorkspace.getState().doc.sampleOrder.length > 0,
        run: () => {
          setView('layout')
          setStrategy(true)
        },
      }),
    [setView, setStrategy],
  )

  if (doc.sampleOrder.length === 0) {
    return (
      <EmptyState
        icon={LayoutTemplate}
        title="No samples yet"
        hint="Import FCS files in the Workspace and gate your populations, then arrange plots into a figure here."
        action={{ label: 'Go to Workspace', onClick: () => setView('workspace') }}
      />
    )
  }

  const hasGates = doc.groupOrder.some((g) => (doc.groups[g]?.gateOrder.length ?? 0) > 0)
  return (
    <div className="fs-lay">
      <Sidebar layout={layout} full={full} iter={iter} />
      <div className="fs-lay-main">
        <StrategyDialog />
        {!layout || !full || !iter ? (
          <EmptyState
            icon={LayoutTemplate}
            title="Build a figure"
            hint="A layout is a page of plots, statistics and text, drawn for one sample and repeated for every sample in the group."
            // with gates, the strategy page is the quickest figure: it leads
            action={
              hasGates
                ? {
                    label: 'Gating strategy page',
                    icon: Network,
                    onClick: () => setStrategy(true),
                    testId: 'layout-empty-strategy',
                  }
                : {
                    label: 'Create layout from current gating plot',
                    icon: FilePlus2,
                    onClick: createFromGating,
                    testId: 'layout-create',
                  }
            }
            secondary={
              hasGates && (
                <button
                  type="button"
                  className="fsx-btn fs-empty-action"
                  data-testid="layout-create"
                  onClick={createFromGating}
                >
                  <FilePlus2 size={14} aria-hidden /> Create layout from current gating plot
                </button>
              )
            }
          />
        ) : (
          <>
            <LayoutToolbar
              layout={layout}
              full={full}
              env={env}
              iter={iter}
              repeat={repeat ?? iter}
              pinned={!!pinned}
              setIter={showSample}
              sampleIds={sampleIds}
              onFit={fitToWidth}
            />
            <div className="fs-lay-body" style={{ '--fs-pages-w': `${pagesW}px` } as CSSProperties}>
              {pagesW > 0 && (
                <PagesPanel
                  full={full}
                  sheet={layout}
                  env={thumbEnv}
                  iter={repeat ?? iter}
                  sampleIds={sampleIds}
                />
              )}
              <PanelResizer
                side="left"
                inline
                width={pagesW}
                onChange={changePagesW}
                min={110}
                max={360}
                reset={PAGES_W_DEFAULT}
                collapseBelow={70}
                label="Resize pages panel"
              />
              <section
                ref={scroller}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable page area, focused after creating a layout
                tabIndex={0}
                aria-label="Page canvas"
                className="fs-lay-scroll"
                data-zoom={zoom}
                data-testid="layout-scroll"
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) setSelection([])
                }}
              >
                <PageCanvas layout={layout} env={env} iter={iter} zoom={zoom} sample={sample} />
                <span className="fs-lay-live" role="status" data-testid="layout-announce">
                  {live}
                </span>
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
