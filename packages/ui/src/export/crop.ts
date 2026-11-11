import type { LayoutItem, LayoutSheet } from '@flowstate/state'
import { rotatedBounds } from '../views/layout/geometry'

/** What a PNG covers: the content's bounds plus a margin, or the whole page. */
export type PngArea = 'content' | 'page'

/** Margin around the content when a PNG is cropped to it, in points. */
export const CROP_MARGIN = 12

/** Bounding box of the items, or null for an empty page. */
export function contentBounds(
  all: readonly Pick<LayoutItem, 'x' | 'y' | 'w' | 'h' | 'rotation'>[],
): { x: number; y: number; w: number; h: number } | null {
  if (all.length === 0) return null
  // a turned item covers the box that encloses it
  const items = all.map(rotatedBounds)
  const x0 = Math.min(...items.map((i) => i.x))
  const y0 = Math.min(...items.map((i) => i.y))
  const x1 = Math.max(...items.map((i) => i.x + i.w))
  const y1 = Math.max(...items.map((i) => i.y + i.h))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/**
 * The sheet cropped to its content: items shifted so the content (plus `margin`) fills a custom-size
 * page. An empty sheet (nothing to crop to) is returned as it is.
 */
export function cropSheet(sheet: LayoutSheet, margin = CROP_MARGIN): LayoutSheet {
  const b = contentBounds(sheet.items)
  if (!b) return sheet
  // never crop to more than the page (items dragged off it stay clipped as on the page)
  const x0 = Math.max(0, b.x - margin)
  const y0 = Math.max(0, b.y - margin)
  const width = Math.max(1, Math.round(b.x + b.w + margin - x0))
  const height = Math.max(1, Math.round(b.y + b.h + margin - y0))
  return {
    ...sheet,
    page: { ...sheet.page, size: 'custom', width, height },
    items: sheet.items.map((i) => ({ ...i, x: i.x - x0, y: i.y - y0 })),
  }
}
