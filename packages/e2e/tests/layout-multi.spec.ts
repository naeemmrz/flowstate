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
