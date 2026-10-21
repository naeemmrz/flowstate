import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page) {
  await page.addInitScript(`window.__blobs = ${ANALYSE}`)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'demo_pbmc.fcs',
      mimeType: 'application/octet-stream',
      buffer: readFileSync(DEMO),
    })
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
}

interface Blobs {
  /** Isolated markers found (small, roughly square connected components of painted pixels). */
  n: number
  /** Share of those markers whose bounding-box corners are painted (squares) rather than empty (circles). */
  cornerFilled: number
}

/**
 * Finds isolated markers (fully opaque pixels only, so anti-aliased edges do not blur the shape)
 * in an RGBA bitmap and reports how many have painted corners. A round marker leaves its
 * bounding-box corners empty; a square one fills them.
 */
const ANALYSE = `(data, w, h) => {
  const seen = new Uint8Array(w * h)
  const a = (i) => data[i * 4 + 3]
  let n = 0, filled = 0
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || a(s) < 200) continue
    const stack = [s]; seen[s] = 1
    let x0 = w, x1 = -1, y0 = h, y1 = -1, count = 0
    while (stack.length) {
      const i = stack.pop(); const x = i % w, y = (i / w) | 0; count++
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
      for (const j of [i - 1, i + 1, i - w, i + w]) {
        if (j < 0 || j >= w * h || seen[j] || a(j) < 200) continue
        if ((j === i - 1 && x === 0) || (j === i + 1 && x === w - 1)) continue
        seen[j] = 1; stack.push(j)
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1
    if (bw < 8 || bh < 8 || bw > 48 || bh > 48 || Math.abs(bw - bh) > 2) continue
    if (count > bw * bh) continue
    n++
    const corners = [y0 * w + x0, y0 * w + x1, y1 * w + x0, y1 * w + x1]
    if (corners.filter((c) => a(c) >= 200).length >= 3) filled++
  }
  return { n, cornerFilled: n ? filled / n : 0 }
}`

async function plotBlobs(page: Page): Promise<Blobs> {
  return page.evaluate(() => {
    const f = (
      window as unknown as { __blobs: (d: Uint8ClampedArray, w: number, h: number) => Blobs }
    ).__blobs
    const c = document.querySelector('canvas.fs-g-canvas') as HTMLCanvasElement
    const ctx = c.getContext('2d') as CanvasRenderingContext2D
    return f(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)
  })
}

/** Painted (opaque) pixels in the plot image of the first layout item. */
async function layoutInk(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const el = document.querySelector('[data-testid=layout-page] svg image') as SVGImageElement
    const href = el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? ''
    const img = new Image()
    await new Promise((res, rej) => {
      img.onload = res
      img.onerror = rej
      img.src = href
    })
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const ctx = c.getContext('2d') as CanvasRenderingContext2D
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let k = 3; k < d.length; k += 4) if ((d[k] as number) >= 200) n++
    return n
  })
}

test.describe('point shape', () => {
  // A high pixel ratio makes markers large enough in the bitmap to tell circles from squares.
  test.use({ deviceScaleFactor: 3 })
  test('circle draws round markers and square draws square ones in the gating plot', async ({
    page,
  }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('gate-hitarea')).toBeVisible()
    // One large plot (the 2x2 grid's cells are too small for isolated markers).
    await page.getByRole('button', { name: '1 plot', exact: true }).click()
    // Few, large points so isolated markers exist (density plot: pseudocolour points).
    await page.getByLabel('Maximum events per plot').fill('1000')
    const size = page.getByLabel('Point size', { exact: true })
    await size.fill((await size.getAttribute('max')) ?? '5')

    await page.getByRole('button', { name: 'Circle', exact: true }).click()
    await expect.poll(async () => (await plotBlobs(page)).n, { timeout: 15_000 }).toBeGreaterThan(3)
    const round = await plotBlobs(page)
    expect(round.cornerFilled).toBeLessThan(0.2)

    await page.getByRole('button', { name: 'Square', exact: true }).click()
    await expect
      .poll(async () => (await plotBlobs(page)).cornerFilled, { timeout: 15_000 })
      .toBeGreaterThan(0.8)
  })

  test('layout plots honour the point shape in their rendered image', async ({ page }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-create').click()
    const item = page.getByTestId('layout-item-plot')
    await expect(item).toBeVisible()
    await item.click()
    await expect.poll(() => layoutInk(page), { timeout: 20_000 }).toBeGreaterThan(0)
    const small = await layoutInk(page)
    // Large points: the same events cover more of the image (default shape is circle).
    await page.getByLabel('Point size').first().fill('5')
    await expect(page.getByLabel('Point shape').first()).toHaveValue('circle')
    await expect.poll(() => layoutInk(page), { timeout: 20_000 }).toBeGreaterThan(small * 1.2)
    const circle = await layoutInk(page)
    // The same points as squares cover clearly more area than as circles (a circle is π/4 of its box).
    await page.getByLabel('Point shape').first().selectOption('square')
    await expect.poll(() => layoutInk(page), { timeout: 20_000 }).toBeGreaterThan(circle * 1.03)
    const square = await layoutInk(page)
    await page.getByLabel('Point shape').first().selectOption('circle')
    await expect.poll(() => layoutInk(page), { timeout: 20_000 }).toBeLessThan(square * 0.97)
  })
})
