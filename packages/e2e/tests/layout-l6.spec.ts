import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const LONG = `${'donor-panel-stimulated-'.repeat(4).slice(0, 86)}.fcs`

test.use({ viewport: { width: 1280, height: 720 } })

async function load(page: Page, name = 'demo_pbmc.fcs') {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name,
      mimeType: 'application/octet-stream',
      buffer: readFileSync(DEMO),
    })
  await expect(page.getByText(name.replace('.fcs', '').slice(0, 20)).first()).toBeVisible({
    timeout: 30_000,
  })
}

test.describe('layout round 6', () => {
  test('gating strategy dialog: fixed width, no sideways scroll, middle ellipsis, resizable', async ({
    page,
  }) => {
    expect(LONG.length).toBeGreaterThanOrEqual(90)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await load(page, LONG)
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-strategy-side').click()
    const dialog = page.getByTestId('strategy-dialog')
    await expect(dialog).toBeVisible()
    const size = () =>
      dialog.evaluate((d) => ({ w: d.clientWidth, sw: d.scrollWidth, h: d.clientHeight }))
    const first = await size()
    expect(first.w).toBeGreaterThan(560)
    expect(first.w).toBeLessThanOrEqual(640)
    expect(first.sw).toBeLessThanOrEqual(first.w)
    const sample = dialog.getByLabel('Strategy sample')
    await expect(sample).toHaveAttribute('title', LONG.replace('.fcs', ''))
    const label = await sample.locator('option:checked').textContent()
    expect(label).toContain('…')
    expect((label ?? '').length).toBeLessThan(LONG.length)
    await page.screenshot({ path: '../../demo/out/shots/l6/strategy-long.png' })

    // drag the corner grip: the dialog grows and the size is remembered per dialog
    const grip = dialog.getByTestId('modal-grip')
    const g = await grip.boundingBox()
    if (!g) throw new Error('no grip')
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2)
    await page.mouse.down()
    await page.mouse.move(g.x + g.width / 2 + 60, g.y + g.height / 2 + 30, { steps: 6 })
    await page.mouse.up()
    const grown = await size()
    expect(grown.w).toBeGreaterThan(first.w + 80)
    expect((await size()).sw).toBeLessThanOrEqual(grown.w)
    const stored = await page.evaluate(() =>
      localStorage.getItem('flowstate.dialog.strategy-dialog'),
    )
    expect(JSON.parse(stored ?? 'null')).toMatchObject({ w: grown.w + 2 })
    const db = await dialog.boundingBox()
    const gb = await grip.boundingBox()
    if (!db || !gb) throw new Error('no boxes')
    expect(db.y + db.height - (gb.y + gb.height)).toBeLessThan(16)
    expect(db.x + db.width - (gb.x + gb.width)).toBeLessThan(16)
    await page.screenshot({ path: '../../demo/out/shots/l6/strategy-resized.png' })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await page.getByTestId('layout-strategy-side').click()
    expect((await size()).w).toBe(grown.w)

    // arrow keys resize by 16 px; double-click resets
    await grip.focus()
    await page.keyboard.press('ArrowRight')
    expect((await size()).w).toBe(grown.w + 16)
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    expect((await size()).w).toBe(grown.w - 16)
    await grip.dblclick()
    expect((await size()).w).toBe(first.w)
    expect(
      await page.evaluate(() => localStorage.getItem('flowstate.dialog.strategy-dialog')),
    ).toBeNull()
    expect(errors).toEqual([])
  })

  test('layout contour options change the exported lines; points default to 2.5; no rainbow', async ({
    page,
  }) => {
    await load(page)
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
    // page style defaults
    await expect(page.getByLabel('Colour map').first()).toBeVisible()
    await expect(
      page
        .getByLabel('Colour map')
        .first()
        .locator('option', { hasText: /rainbow/i }),
    ).toHaveCount(0)
    const sizes = await page
      .getByRole('spinbutton', { name: /Point size/ })
      .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))
    expect(sizes).toContain('2.5')
    await page.getByTestId('layout-item-plot').click()
    await page.getByLabel('Plot type').selectOption('contour')
    const lines = () =>
      page.getByTestId('layout-page').locator('svg path[stroke-linecap="round"][fill="none"]')
    await expect(lines()).toHaveCount(9, { timeout: 15_000 })
    const opts = page.getByTestId('contour-options').last()
    await expect(opts).toBeVisible()
    const levels = opts.getByLabel('Levels')
    await levels.fill('4')
    await expect(lines()).toHaveCount(4, { timeout: 15_000 })
    await opts.getByLabel('Contour colour').selectOption('level')
    await opts.getByTestId('contour-fill').check()
    await expect(
      page.getByTestId('layout-page').locator('svg path[fill-rule="evenodd"]'),
    ).toHaveCount(4, {
      timeout: 15_000,
    })
    await page.screenshot({ path: '../../demo/out/shots/l6/layout-contour.png' })
  })

  test('gating contour options change the drawn levels', async ({ page }) => {
    await load(page)
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await page.getByRole('button', { name: 'Contour', exact: true }).click()
    const canvas = page.locator('canvas.fs-g-canvas').first()
    await expect(canvas).toHaveAttribute('data-contour-levels', '9', { timeout: 20_000 })
    const panel = page.getByTestId('contour-options')
    await panel.getByLabel('Levels').fill('5')
    await expect(canvas).toHaveAttribute('data-contour-levels', '5')
    await panel.getByTestId('contour-fill').check()
    await panel.getByLabel('Contour colour').selectOption('level')
    await page.screenshot({ path: '../../demo/out/shots/l6/gating-contour.png' })
    await page.getByRole('button', { name: 'Density', exact: true }).click()
    await expect(canvas).not.toHaveAttribute('data-contour-levels', /.+/)
  })
})
