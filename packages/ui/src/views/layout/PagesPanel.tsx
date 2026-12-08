import {
  fixedPageSamples,
  type LayoutDoc,
  type LayoutPageDoc,
  type LayoutSheet,
  layoutSheet,
  pageDims,
  useWorkspace,
} from '@flowstate/state'
import { useSetAtom } from 'jotai'
import { ArrowDown, ArrowUp, Copy, Files, Pin, PinOff, Plus, Repeat, Trash2 } from 'lucide-react'
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { askConfirm } from '../../design-system/confirm'
import { layoutListName, type RenderEnv } from '../../export'
import { ContextMenu, type MenuEntry } from '../gating/ContextMenu'
import {
  addPage,
  applyPageToAllSamples,
  duplicatePage,
  duplicatePages,
  movePage,
  movePages,
  removePage,
  removePages,
  setPageSample,
} from './actions'
import { activePageAtom, layoutSelectionAtom } from './atoms'
import { samplesWithoutPage } from './items'
import { usePageSvg } from './useRender'

const PAGE_MIME = 'application/x-flowstate-layout-page'

/** Whether the element is (near) the visible part of the page strip. */
function useVisible<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (typeof IntersectionObserver === 'undefined') return setVisible(true)
    const io = new IntersectionObserver((es) => setVisible(es.some((e) => e.isIntersecting)), {
      rootMargin: '120px 0px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return [ref, visible]
}

/** Live SVG thumbnail of one page drawn for one sample. */
const Thumb = memo(
  function Thumb({
    env,
    full,
    page,
    sampleId,
  }: {
    env: RenderEnv | null
    full: LayoutDoc
    page: LayoutPageDoc
    sampleId: string | null
  }) {
    const [ref, visible] = useVisible<HTMLSpanElement>()
    // biome-ignore lint/correctness/useExhaustiveDependencies: the sheet depends on this page and the shared settings only
    const sheet = useMemo(
      () => layoutSheet(full, page.id),
      [page, full.page, full.style, full.name, full.groupId, full.id],
    )
    const { svg, stale } = usePageSvg(env, sheet, sampleId, 400, visible)
    const { width, height } = pageDims(sheet.page)
    return (
      <span
        ref={ref}
        className="fs-lay-pthumb"
        data-stale={stale || undefined}
        style={{ aspectRatio: `${width} / ${height}` }}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: markup comes from our own renderer, which escapes every user string
        dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
      />
    )
  },
  (a, b) =>
    a.env === b.env &&
    a.page === b.page &&
    a.sampleId === b.sampleId &&
    a.full.page === b.full.page &&
    a.full.style === b.full.style &&
    a.full.name === b.full.name &&
    a.full.groupId === b.full.groupId,
)

/**
 * PowerPoint-style page strip: live thumbnails labelled with the sample each page shows, click to
 * open, drag (or Alt+arrows) to reorder, buttons and a right-click menu for new / duplicate / delete
 * and for generating the page for every sample.
 */
export function PagesPanel({
  full,
  sheet,
  env,
  iter,
  sampleIds,
}: {
  full: LayoutDoc
  sheet: LayoutSheet
  env: RenderEnv | null
  iter: string
  sampleIds: string[]
}) {
  const doc = useWorkspace((s) => s.doc)
  const setPage = useSetAtom(activePageAtom)
  const setSelection = useSetAtom(layoutSelectionAtom)
  const [menu, setMenu] = useState<{ x: number; y: number; pageId: string } | null>(null)
  const [drop, setDrop] = useState<number | null>(null)
  // Shift / Ctrl+click pick several pages (empty: just the open page)
  const [picked, setPicked] = useState<string[]>([])
  const anchor = useRef<string | null>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const current = sheet.pageId ?? ''
  const index = Math.max(
    0,
    full.pages.findIndex((p) => p.id === current),
  )

  const pinnedTo = (sample: string | null | undefined) =>
    sample && doc.samples[sample] ? sample : null
  const open = (pageId: string) => {
    if (pageId !== current) setSelection([])
    setPage(pageId)
  }
  // pages that vanished (deleted, undo) leave the selection
  const ids = full.pages.map((p) => p.id)
  const chosen = picked.filter((id) => ids.includes(id))
  const many = chosen.length > 1
  const clickPage = (e: MouseEvent, pageId: string, i: number) => {
    if (e.shiftKey) {
      const from = Math.max(0, ids.indexOf(anchor.current ?? current))
      const [a, b] = from < i ? [from, i] : [i, from]
      setPicked(ids.slice(a, b + 1))
      open(pageId)
    } else if (e.ctrlKey || e.metaKey) {
      const base = chosen.length > 0 ? chosen : [current]
      const next = base.includes(pageId) ? base.filter((id) => id !== pageId) : [...base, pageId]
      anchor.current = pageId
      setPicked(next.length > 1 ? ids.filter((id) => next.includes(id)) : [])
      if (next.length === 1 && next[0]) open(next[0])
    } else {
      anchor.current = pageId
      setPicked([])
      open(pageId)
    }
  }
  const doRemoveMany = (pageIds: string[]) => {
    const keep = full.pages.length - pageIds.length
    if (keep < 1) return
    void askConfirm({
      title: `Delete ${pageIds.length} pages?`,
      message: 'The pages and everything on them are removed (Undo brings them back).',
      confirmLabel: `Delete ${pageIds.length} pages`,
      danger: true,
    }).then((ok) => {
      if (!ok) return
      const next = removePages(full, pageIds)
      setPicked([])
      if (next) {
        open(next)
        focusSoon(next)
      }
    })
  }
  const doDuplicateMany = (pageIds: string[]) => {
    const copies = duplicatePages(full, pageIds)
    setPicked(copies.length > 1 ? copies : [])
    const first = copies[0]
    if (first) open(first)
  }
  const focusSoon = (pageId: string) =>
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>(`[data-page="${pageId}"]`)?.focus(),
    )
  // A new page goes right after the page it was made from and shows the same sample.
  const doAdd = (after = index) => {
    const id = addPage(full, after, pinnedTo(full.pages[after]?.sample))
    open(id)
    focusSoon(id)
  }
  const doDuplicate = (pageId: string) => {
    const id = duplicatePage(full, pageId)
    if (id) {
      open(id)
      focusSoon(id)
    }
  }
  const doRemove = (pageId: string) => {
    const next = removePage(full, pageId)
    if (next) {
      open(next)
      focusSoon(next)
    }
  }
  const doMove = (pageId: string, to: number) => {
    if (to < 0 || to >= full.pages.length) return
    movePage(full, pageId, to)
    focusSoon(pageId)
  }

  const onKey = (e: KeyboardEvent, pageId: string, i: number) => {
    const target =
      e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : e.key === 'Home' ? 0 : null
    if (target !== null || e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      const to = e.key === 'End' ? full.pages.length - 1 : (target as number)
      if (to < 0 || to >= full.pages.length) return
      if (e.altKey) doMove(pageId, to)
      else if (e.shiftKey) {
        // Shift+arrows grow the selection from the anchor
        const from = Math.max(0, ids.indexOf(anchor.current ?? pageId))
        const [a, b] = from < to ? [from, to] : [to, from]
        anchor.current = anchor.current ?? pageId
        setPicked(ids.slice(a, b + 1))
        const p = full.pages[to]
        if (p) {
          open(p.id)
          focusSoon(p.id)
        }
      } else {
        setPicked([])
        const p = full.pages[to]
        if (p) {
          open(p.id)
          focusSoon(p.id)
        }
      }
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      e.stopPropagation()
      if (many && chosen.includes(pageId)) return doRemoveMany(chosen)
      // A stray Delete must never drop a whole page silently.
      const n = full.pages[i]?.items.length ?? 0
      if (full.pages.length <= 1) return
      void askConfirm({
        title: `Delete page ${i + 1}?`,
        message: `The page and its ${n} ${n === 1 ? 'item' : 'items'} are removed (Undo brings them back).`,
        confirmLabel: 'Delete page',
        danger: true,
      }).then((ok) => {
        if (ok) doRemove(pageId)
        else focusSoon(pageId)
      })
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      open(pageId)
    }
  }

  const dropIndex = (e: DragEvent<HTMLLIElement>, i: number) => {
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientY < r.top + r.height / 2 ? i : i + 1
  }
  const onDrop = (e: DragEvent) => {
    const raw = e.dataTransfer.getData(PAGE_MIME)
    const at = drop
    setDrop(null)
    if (!raw || at === null) return
    e.preventDefault()
    const dragged = (JSON.parse(raw) as string[]).filter((id) => ids.includes(id))
    if (dragged.length > 1) return movePages(full, dragged, at)
    const pageId = dragged[0]
    if (!pageId) return
    const from = full.pages.findIndex((p) => p.id === pageId)
    if (from < 0) return
    // `at` is a gap index in the current order; the move command indexes after removal.
    const to = at > from ? at - 1 : at
    if (to !== from) doMove(pageId, to)
  }

  const menuFor = (pageId: string): MenuEntry[] => {
    if (many && chosen.includes(pageId))
      return [
        {
          label: `Duplicate ${chosen.length} pages`,
          icon: <Copy size={13} />,
          onSelect: () => doDuplicateMany(chosen),
        },
        ...(chosen.length < full.pages.length
          ? [
              null,
              {
                label: `Delete ${chosen.length} pages`,
                icon: <Trash2 size={13} />,
                danger: true,
                onSelect: () => doRemoveMany(chosen),
              },
            ]
          : []),
      ]
    const i = full.pages.findIndex((p) => p.id === pageId)
    const pinned = pinnedTo(full.pages[i]?.sample)
    const todo = samplesWithoutPage(full, pageId, sampleIds, iter, doc.samples)
    return [
      { label: 'New page after', icon: <Plus size={13} />, onSelect: () => doAdd(i) },
      { label: 'Duplicate page', icon: <Copy size={13} />, onSelect: () => doDuplicate(pageId) },
      ...(todo.length > 0
        ? [
            {
              label: 'Apply to all samples',
              icon: <Files size={13} />,
              onSelect: () => applyPageToAllSamples(full, pageId, sampleIds, iter),
            },
          ]
        : []),
      ...(pinned
        ? [
            {
              label: 'Repeat for every sample',
              icon: <PinOff size={13} />,
              onSelect: () => setPageSample(full, pageId, null),
            },
          ]
        : sampleIds.length > 1
          ? [
              {
                label: `Pin to ${doc.samples[iter]?.name ?? iter}`,
                icon: <Pin size={13} />,
                onSelect: () => setPageSample(full, pageId, iter),
              },
            ]
          : []),
      null,
      ...(i > 0
        ? [{ label: 'Move up', icon: <ArrowUp size={13} />, onSelect: () => doMove(pageId, i - 1) }]
        : []),
      ...(i < full.pages.length - 1
        ? [
            {
              label: 'Move down',
              icon: <ArrowDown size={13} />,
              onSelect: () => doMove(pageId, i + 1),
            },
          ]
        : []),
      ...(full.pages.length > 1
        ? [
            null,
            {
              label: 'Delete page',
              icon: <Trash2 size={13} />,
              danger: true,
              onSelect: () => doRemove(pageId),
            },
          ]
        : []),
    ]
  }

  return (
    <aside className="fs-lay-pages" aria-label="Pages" data-testid="layout-pages">
      <header className="fs-lay-sec">
        <span>Pages</span>
        <span className="fs-lay-pages-tools">
          <button
            type="button"
            className="fs-lay-iconbtn"
            title="New page after this one"
            aria-label="New page"
            data-testid="layout-page-new"
            onClick={() => doAdd()}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title="Duplicate this page"
            aria-label="Duplicate page"
            data-testid="layout-page-duplicate"
            onClick={() => doDuplicate(current)}
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className="fs-lay-iconbtn"
            title={full.pages.length > 1 ? 'Delete this page' : 'A layout keeps at least one page'}
            aria-label="Delete page"
            data-testid="layout-page-delete"
            disabled={full.pages.length <= 1}
            onClick={() => doRemove(current)}
          >
            <Trash2 size={13} />
          </button>
        </span>
      </header>
      <ol
        ref={listRef}
        className="fs-lay-plist"
        aria-label="Layout pages"
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
        }}
      >
        {full.pages.map((p, i) => {
          const active = p.id === current
          const cls = [
            'fs-lay-pitem',
            active ? 'is-active' : '',
            chosen.includes(p.id) && many ? 'is-picked' : '',
            drop === i ? 'drop-before' : '',
            drop === i + 1 && i === full.pages.length - 1 ? 'drop-after' : '',
          ]
            .filter(Boolean)
            .join(' ')
          const pinned = pinnedTo(p.sample)
          const shown = pinned ?? iter
          // a comparison page (every item fixed to a sample) shows its own samples, whichever is current
          const compared = pinned ? [] : fixedPageSamples(doc.samples, layoutSheet(full, p.id))
          const name =
            compared.length > 1
              ? `${compared.length} samples compared`
              : layoutListName(doc, full, compared[0] ?? shown, 48)
          const where =
            compared.length > 1
              ? `compares ${compared.map((sid) => doc.samples[sid]?.name ?? sid).join(', ')}`
              : pinned || compared.length === 1
                ? `shows ${name}`
                : sampleIds.length > 1
                  ? `repeats for every sample (showing ${name})`
                  : `shows ${name}`
          const repeats = !pinned && compared.length === 0 && sampleIds.length > 1
          return (
            <li
              key={p.id}
              className={cls}
              draggable
              onDragStart={(e) => {
                // dragging a picked page takes every picked page along
                e.dataTransfer.setData(
                  PAGE_MIME,
                  JSON.stringify(many && chosen.includes(p.id) ? chosen : [p.id]),
                )
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(PAGE_MIME)) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setDrop(dropIndex(e, i))
              }}
              onDrop={onDrop}
              onDragEnd={() => setDrop(null)}
            >
              <span className="fs-lay-pnum" aria-hidden="true">
                {i + 1}
              </span>
              <button
                type="button"
                className="fs-lay-pbtn"
                data-page={p.id}
                data-testid="layout-page-thumb"
                aria-current={active ? 'page' : undefined}
                aria-label={`Page ${i + 1} of ${full.pages.length}, ${where}`}
                title={`Page ${i + 1} ${where} · Shift or Ctrl+click picks several · drag or Alt+↑/↓ to reorder · right-click for more`}
                aria-pressed={many ? chosen.includes(p.id) : undefined}
                onClick={(e) => clickPage(e, p.id, i)}
                onKeyDown={(e) => onKey(e, p.id, i)}
                onContextMenu={(e: MouseEvent) => {
                  e.preventDefault()
                  if (!(many && chosen.includes(p.id))) {
                    setPicked([])
                    open(p.id)
                  }
                  setMenu({ x: e.clientX, y: e.clientY, pageId: p.id })
                }}
              >
                <Thumb env={env} full={full} page={p} sampleId={iter} />
                <span
                  className={`fs-lay-pname${repeats ? ' is-repeat' : ''}`}
                  data-testid="layout-page-sample"
                >
                  {repeats && <Repeat size={11} aria-hidden="true" />}
                  {name}
                </span>
              </button>
            </li>
          )
        })}
      </ol>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuFor(menu.pageId)}
          onClose={() => setMenu(null)}
        />
      )}
    </aside>
  )
}
