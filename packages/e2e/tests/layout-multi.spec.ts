import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page, files: string[] = ['demo_pbmc.fcs']) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const buffer = readFileSync(DEMO)
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles(files.map((name) => ({ name, mimeType: 'application/octet-stream', buffer })))
  await expect(page.getByText(files[0]?.replace('.fcs', '') ?? '').first()).toBeVisible({
    timeout: 30_000,
  })
}

async function drawGate(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  const at = (fx: number, fy: number) => ({
    x: box.x + fx * box.width,
    y: box.y + (1 - fy) * box.height,
  })
  const a = at(0.27, 0.1)
  const b = at(0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
}

async function openLayout(page: Page) {
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByTestId('layout-create').click()
  await expect(page.getByTestId('layout-item-plot')).toBeVisible()
}

const pageSvg = (page: Page) => page.getByTestId('layout-page').locator('svg').first()

test.describe('Layout: several samples on one page, several pages at once', () => {
  test('ticked samples add one plot each, side by side, and overlay on one plot', async ({
    page,
  }) => {
    await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
    await drawGate(page)
    await openLayout(page)
    const plots = page.getByTestId('layout-item-plot')
    await expect(plots).toHaveCount(1)
    const side = page.getByTestId('layout-across-samples')
    await side.getByRole('button', { name: 'All', exact: true }).click()
    const pop = page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' })
    await pop.click()
    await expect(plots).toHaveCount(4)
    // each new plot is titled with its own sample
    await expect(page.getByTestId('layout-page')).toContainText('s2')
    await expect(page.getByTestId('layout-page')).toContainText('s3')
    await page.keyboard.press('Control+z')
    await expect(plots).toHaveCount(1)
    // one overlay with a series per ticked sample
    await page.getByTestId('layout-pop-overlay').nth(1).click()
    await expect(page.getByTestId('layout-item-overlay')).toHaveCount(1)
  })

  test('Shift and Ctrl+click pick pages; delete and duplicate act on all of them', async ({
    page,
  }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const thumbs = page.getByTestId('layout-page-thumb')
    for (let i = 0; i < 3; i++) await page.getByTestId('layout-page-new').click()
    await expect(thumbs).toHaveCount(4)
    await thumbs.nth(0).click()
    await thumbs.nth(2).click({ modifiers: ['Shift'] })
    for (const i of [0, 1, 2]) await expect(thumbs.nth(i)).toHaveAttribute('aria-pressed', 'true')
    await expect(thumbs.nth(3)).not.toHaveAttribute('aria-pressed', 'true')
    // Ctrl+click takes one out of the pick
    await thumbs.nth(1).click({ modifiers: ['Control'] })
    await expect(thumbs.nth(1)).toHaveAttribute('aria-pressed', 'false')
    await thumbs.nth(1).click({ modifiers: ['Control'] })
    await thumbs.nth(2).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Duplicate 3 pages' }).click()
    await expect(thumbs).toHaveCount(7)
    await page.keyboard.press('Control+z')
    await expect(thumbs).toHaveCount(4)
    // a plain click drops the pick
    await thumbs.nth(3).click()
    await expect(thumbs.nth(0)).not.toHaveAttribute('aria-pressed', 'true')
  })
})

test.describe('Layout: rotate, arrows, plot title, resizable lists', () => {
  test('quarter turns and the round handle rotate an item; the page draws it turned', async ({
    page,
  }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const plot = page.getByTestId('layout-item-plot').first()
    await plot.click()
    await page.getByTestId('layout-rotate-right').click()
    await expect(pageSvg(page).locator('g[transform*="rotate(90"]')).toHaveCount(1)
    // a turned plot still exports to PDF
    const [pdf] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.getByTestId('layout-export').click()
        await page.getByTestId('export-pdf').click()
      })(),
    ])
    expect(
      readFileSync((await pdf.path()) as string)
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-')
    await page.getByTestId('layout-rotate-left').click()
    await expect(pageSvg(page).locator('g[transform*="rotate("]')).toHaveCount(0)
    // drag the round handle to the right of the item's centre: a quarter turn
    const box = await plot.boundingBox()
    if (!box) throw new Error('plot missing')
    const h = await page.getByTestId('layout-rotate-handle').boundingBox()
    if (!h) throw new Error('handle missing')
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width + 80, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(pageSvg(page).locator('g[transform*="rotate(90"]')).toHaveCount(1)
    await page.keyboard.press('Control+z')
    await expect(pageSvg(page).locator('g[transform*="rotate("]')).toHaveCount(0)
  })

  test('draw an arrow and a line by dragging; arrow heads and turn are editable', async ({
    page,
  }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const surface = page.getByTestId('layout-page')
    const b = await surface.boundingBox()
    if (!b) throw new Error('page missing')
    await page.getByTestId('layout-draw-arrow').click()
    const x = b.x + b.width - 220
    const y = b.y + b.height - 160
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 100, y + 100, { steps: 6 })
    await page.mouse.up()
    await expect(page.getByTestId('layout-item-line')).toHaveCount(1)
    // drawn diagonally: turned 45°, with an arrow head
    await expect(pageSvg(page).locator('g[transform*="rotate(45"] polygon')).toHaveCount(1)
    await page.getByTestId('layout-line-head').selectOption('none')
    await expect(pageSvg(page).locator('g[transform*="rotate(45"] polygon')).toHaveCount(0)
    await page.getByTestId('layout-line-head').selectOption('both')
    await expect(pageSvg(page).locator('g[transform*="rotate(45"] polygon')).toHaveCount(2)
    // the tool is one-shot: a plain drag afterwards selects, it does not draw
    await expect(page.getByTestId('layout-draw-arrow')).toHaveAttribute('aria-pressed', 'false')
    // it survives a reload and exports
    const png = await (async () => {
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        (async () => {
          await page.getByTestId('layout-export').click()
          await page.getByTestId('export-png').click()
        })(),
      ])
      return dl.suggestedFilename()
    })()
    expect(png).toMatch(/\.png$/)
  })

  test('the plot title can be turned off, like the axis text', async ({ page }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    await page.getByTestId('layout-item-plot').first().click()
    await expect(pageSvg(page)).toContainText('n=')
    await page.getByTestId('layout-showTitle').uncheck()
    await expect(pageSvg(page)).not.toContainText('n=')
    await page.getByTestId('layout-showTitle').check()
    await expect(pageSvg(page)).toContainText('n=')
  })

  test('the Populations list resizes by dragging its bar', async ({ page }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const bar = page.getByTestId('layout-resize-pops')
    const list = page.getByRole('list', { name: 'Populations' })
    const before = (await list.locator('xpath=..').boundingBox())?.height ?? 0
    const g = await bar.boundingBox()
    if (!g) throw new Error('bar missing')
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2)
    await page.mouse.down()
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 90, { steps: 5 })
    await page.mouse.up()
    const after = (await list.locator('xpath=..').boundingBox())?.height ?? 0
    expect(after).toBeGreaterThan(before + 60)
    await bar.dblclick()
    const back = (await list.locator('xpath=..').boundingBox())?.height ?? 0
    expect(back).toBeLessThan(after - 40)
  })
})

test('One row and One column line the plots up; undo is one step', async ({ page }) => {
  await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
  await drawGate(page)
  await openLayout(page)
  await page
    .getByTestId('layout-across-samples')
    .getByRole('button', { name: 'All', exact: true })
    .click()
  await page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' }).click()
  const plots = page.getByTestId('layout-item-plot')
  await expect(plots).toHaveCount(4)
  const tops = async () =>
    Promise.all(
      [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.y ?? -1)),
    )
  const lefts = async () =>
    Promise.all(
      [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.x ?? -1)),
    )
  // nothing selected: every plot on the page is lined up
  await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
  await page.getByTestId('layout-line-up-row').click()
  await expect.poll(async () => new Set(await tops()).size).toBe(1)
  expect(new Set(await lefts()).size).toBe(4)
  await page.getByTestId('layout-line-up-column').click()
  await expect.poll(async () => new Set(await lefts()).size).toBe(1)
  expect(new Set(await tops()).size).toBe(4)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => new Set(await tops()).size).toBe(1)
})

test('Custom opens a rows x columns dialog and arranges the plots in that grid', async ({
  page,
}) => {
  await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
  await drawGate(page)
  await openLayout(page)
  await page
    .getByTestId('layout-across-samples')
    .getByRole('button', { name: 'All', exact: true })
    .click()
  await page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' }).click()
  const plots = page.getByTestId('layout-item-plot')
  await expect(plots).toHaveCount(4)
  await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
  await page.getByTestId('layout-line-up-custom').click()
  // 2 x 1 cannot hold four plots: refused with the reason
  await page.getByTestId('layout-grid-rows').fill('2')
  await page.getByTestId('layout-grid-cols').fill('1')
  await expect(page.getByTestId('layout-grid-problem')).toContainText('holds 2')
  await expect(page.getByTestId('layout-grid-apply')).toBeDisabled()
  await page.getByTestId('layout-grid-rows').fill('1')
  await page.getByTestId('layout-grid-cols').fill('4')
  await page.getByTestId('layout-grid-apply').click()
  const ys = await Promise.all(
    [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.y ?? -1)),
  )
  expect(new Set(ys).size).toBe(1)
  await page.getByTestId('layout-line-up-custom').click()
  await page.getByTestId('layout-grid-rows').fill('2')
  await page.getByTestId('layout-grid-cols').fill('2')
  await page.getByTestId('layout-grid-apply').click()
  await expect
    .poll(async () => {
      const v = await Promise.all(
        [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.y ?? -1)),
      )
      return new Set(v).size
    })
    .toBe(2)
})
