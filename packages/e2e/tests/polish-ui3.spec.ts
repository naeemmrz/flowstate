import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import { flowjoEdges } from './edgeGates'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/ui3_', import.meta.url))

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

/** Pixel position for a fraction of the active plot (y = 0 at the bottom; may lie outside). */
async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

async function rect(page: Page, x0: number, y0: number, x1: number, y1: number, name?: string) {
  await page.getByTestId('tool-rect').click()
  const a = await at(page, x0, y0)
  const b = await at(page, x1, y1)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 })
  await page.mouse.move(b.x, b.y, { steps: 4 })
  await page.mouse.up()
  const input = page.getByLabel('Gate name')
  await expect(input).toBeVisible()
  if (name) await input.fill(name)
  await page.keyboard.press('Enter')
}

const focusedTestId = (page: Page) =>
  page.evaluate(
    () => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName,
  )

test.describe('at 1280x720', () => {
  test.use({ viewport: { width: 1280, height: 720 } })

  test('the 2x2 grid fits the stage without scrolling; the stats strip is one line', async ({
    page,
  }) => {
    await loadDemo(page)
    await rect(page, 0.15, 0.15, 0.5, 0.45, 'Lymphocytes')
    const grid = page.getByTestId('gating-multi')
    const g = await grid.boundingBox()
    if (!g) throw new Error('no grid')
    expect(await grid.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    for (const c of await page.locator('[data-testid="gating-multi"] > *').all()) {
      const b = await c.boundingBox()
      if (!b) throw new Error('no cell')
      expect(b.y + b.height).toBeLessThanOrEqual(g.y + g.height + 1)
    }
    // Each plot fills its cell (wider than tall).
    for (const canvas of await page.locator('canvas.fs-g-canvas').all()) {
      const b = await canvas.boundingBox()
      if (!b) throw new Error('no canvas')
      expect(b.width).toBeGreaterThanOrEqual(b.height - 2)
    }
    const strip = await page.getByRole('status', { name: 'Population statistics' }).boundingBox()
    expect(strip?.height ?? 99).toBeLessThan(34)
    await expect(page.getByTestId('gating-multi-empty').first()).toHaveText(
      /click a population to add it here/,
    )
    await page.screenshot({ path: `${SHOTS}gating_1280.png` })
  })
})

test.describe('fitted child plots and open-ended gates', () => {
  test('a child population plot opens fitted to its own events', async ({ page }) => {
    await loadDemo(page)
    await rect(page, 0.15, 0.15, 0.5, 0.45, 'Lymphocytes')
    const child = page.getByRole('figure', { name: 'Lymphocytes plot' })
    await expect(child).toHaveAttribute('data-xrange', /,/)
    const xr = ((await child.getAttribute('data-xrange')) ?? '').split(',').map(Number)
    // The child's events span a part of 0..262K: the axis is fitted, not the instrument range.
    expect((xr[1] as number) - (xr[0] as number)).toBeLessThan(262144 * 0.7)
    // Gates can still be drawn and edited on the fitted plot.
    await child.click({ position: { x: 5, y: 5 } })
    await rect(page, 0.3, 0.3, 0.6, 0.6, 'Inner')
    await expect(page.getByTestId('tree-Inner')).toBeVisible()
    await page.screenshot({ path: `${SHOTS}gating_fitted.png` })
  })

  test('FlowJo style: a rectangle drawn past the axis edge is open-ended on that side', async ({
    page,
  }) => {
    await flowjoEdges(page)
    await loadDemo(page)
    await page.getByTestId('layout-single').click()
    // dragged from inside out past the bottom-left corner of the frame
    await rect(page, 0.4, 0.5, -0.03, -0.03, 'Low')
    await page.getByTestId('tree-Low').click()
    await expect(page.getByLabel('FSC-A min')).toHaveAttribute('placeholder', /no minimum/)
    await expect(page.getByLabel('FSC-A min')).toHaveValue('')
    await expect(page.getByLabel('SSC-A min')).toHaveAttribute('placeholder', /no minimum/)
    await expect(page.getByLabel('FSC-A max')).not.toHaveValue('')
  })
})

test('gate naming, F6 and the palette keep focus where the user works', async ({ page }) => {
  await loadDemo(page)
  // F6 jumps to the plot.
  await page.getByTestId('tool-rect').focus()
  await page.keyboard.press('F6')
  expect(await focusedTestId(page)).toBe('gate-hitarea')
  // Enter makes a gate, Enter confirms the name: focus is back on the plot.
  await page.keyboard.press('r')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Gate name')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('gate-hitarea')).toBeFocused()
  // Escape in the palette returns to where focus was.
  await page.getByTestId('tool-rect').focus()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByPlaceholder(/Type a command/)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('tool-rect')).toBeFocused()
  // Switching view from the keyboard lands on the view's main region.
  await page.getByTestId('gate-hitarea').focus()
  await page.keyboard.press('1')
  await expect(page.locator('#fs-main')).toBeFocused()
})

test('undo feedback: a toast per press that says what was undone, with Redo', async ({ page }) => {
  await loadDemo(page)
  await page.getByTestId('layout-single').click()
  await rect(page, 0.3, 0.3, 0.6, 0.6)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('toast')).toHaveText('Undid: Edit gate')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('toast')).toHaveText(/^Undid: (Rename|Edit gate|New gate)/)
  await page.getByTestId('toast-action').click()
  await expect(page.getByTestId('toast')).toHaveText(/^Redid: /)
})

test('confirm deletions uses the app dialog (Escape keeps, Enter deletes)', async ({ page }) => {
  let native = false
  page.on('dialog', (d) => {
    native = true
    void d.dismiss()
  })
  await loadDemo(page)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('switch', { name: 'Confirm deletions' }).check()
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible()
  await rect(page, 0.3, 0.3, 0.6, 0.6)
  await page.getByTestId('tree-Gate 1').click()
  await page.keyboard.press('Delete')
  const ask = page.getByTestId('confirm-dialog')
  await expect(ask).toContainText('Delete gate "Gate 1"?')
  await page.screenshot({ path: `${SHOTS}confirm.png` })
  await page.keyboard.press('Escape')
  await expect(ask).toHaveCount(0)
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  await page.getByTestId('tree-Gate 1').click()
  await page.keyboard.press('Delete')
  await expect(ask).toBeVisible()
  // Cancel has the focus: a stray Enter keeps the gate; deleting takes the red button.
  await expect(ask.getByTestId('confirm-cancel')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(ask).toHaveCount(0)
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  await page.getByTestId('tree-Gate 1').click()
  await page.keyboard.press('Delete')
  await ask.getByTestId('confirm-ok').click()
  await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
  expect(native).toBe(false)
})

test.describe('layout', () => {
  test('the first plot is a sensible size; the strategy dialog is a centred modal', async ({
    page,
  }) => {
    await loadDemo(page)
    await rect(page, 0.15, 0.15, 0.5, 0.45, 'Lymphocytes')
    await page.getByRole('button', { name: 'Layout', exact: true }).click()

    // Gating strategy: centred, trapped, Escape closes, focus back on the button.
    const opener = page.getByTestId('layout-strategy-side')
    await opener.click()
    const dlg = page.getByTestId('strategy-dialog')
    await expect(dlg).toBeVisible()
    const b = await dlg.boundingBox()
    const vp = page.viewportSize()
    if (!b || !vp) throw new Error('no box')
    expect(Math.abs(b.x + b.width / 2 - vp.width / 2)).toBeLessThan(4)
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Tab')
      expect(await dlg.evaluate((d) => d.contains(document.activeElement))).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dlg).toHaveCount(0)
    await expect(opener).toBeFocused()

    await page.getByTestId('layout-create').click()
    const plotItem = page.getByTestId('layout-item-plot').first()
    await expect(plotItem).toBeVisible()
    const pageBox = await page.getByTestId('layout-page').boundingBox()
    const item = await plotItem.boundingBox()
    if (!pageBox || !item) throw new Error('no page')
    expect(item.width / pageBox.width).toBeGreaterThan(0.35)
    expect(item.width / pageBox.width).toBeLessThan(0.45)
    await page.screenshot({ path: `${SHOTS}layout.png` })
  })
})

test('the shortcut sheet lists view keys and modifiers, in sections', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.keyboard.press('Shift+?')
  const sheet = page.getByTestId('shortcuts-sheet')
  await expect(sheet).toBeVisible()
  for (const t of [
    'Fit axes to data',
    'Focus the plot',
    'Previous / next sample',
    'Drag without snapping',
  ])
    await expect(sheet).toContainText(t)
  await expect(sheet.getByRole('region', { name: 'Edit' })).toContainText('Undo')
})

test.describe('at 1920x1080', () => {
  test.use({ viewport: { width: 1920, height: 1080 } })
  test('gating grid and layout fill the screen', async ({ page }) => {
    await loadDemo(page)
    await rect(page, 0.15, 0.15, 0.5, 0.45, 'Lymphocytes')
    const grid = page.getByTestId('gating-multi')
    expect(await grid.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    const canvas = await page.locator('canvas.fs-g-canvas').first().boundingBox()
    expect(canvas?.width ?? 0).toBeGreaterThan(300)
    await page.screenshot({ path: `${SHOTS}gating_1920.png` })
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot').first()).toBeVisible()
    await page.waitForTimeout(1500)
    await page.screenshot({ path: `${SHOTS}layout_1920.png` })
  })
})
