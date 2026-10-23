import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function addDemo(page: Page, name = 'demo_pbmc.fcs') {
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer: readFileSync(DEMO) })
  await expect(page.getByText(name.replace(/\.fcs$/, '')).first()).toBeVisible({ timeout: 30_000 })
}

async function openGating(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

async function drawRect(page: Page, f: [number, number, number, number]) {
  await page.getByTestId('tool-rect').click()
  const a = await at(page, f[0], f[1])
  const b = await at(page, f[2], f[3])
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 })
  await page.mouse.move(b.x, b.y, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
}

const selection = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? '')
const userSelect = (page: Page, sel: string) =>
  page
    .locator(sel)
    .first()
    .evaluate((el) => getComputedStyle(el).userSelect)

test.describe('select6: text selection and select all', () => {
  test('the app chrome cannot be highlighted; dialog text can', async ({ page }) => {
    await boot(page)
    await addDemo(page)
    expect(await userSelect(page, 'body')).toBe('none')
    expect(await userSelect(page, '.fs-status')).toBe('none')
    await openGating(page)
    expect(await userSelect(page, '.fs-g-tree')).toBe('none')
    expect(await userSelect(page, '.fs-g-stats')).toBe('none')
    expect(await userSelect(page, '.fs-g-stat')).toBe('text')
    // Ctrl+A and a drag across the labels leave nothing highlighted.
    await page.getByTestId('gate-hitarea').focus()
    await page.keyboard.press('Control+a')
    expect(await selection(page)).toBe('')
    await page.mouse.move(5, 5)
    await page.mouse.down()
    await page.mouse.move(600, 500, { steps: 6 })
    await page.mouse.up()
    expect(await selection(page)).toBe('')
    // The shortcut sheet is prose: its text can be copied.
    await page.keyboard.press('?')
    const dlg = page.getByRole('dialog')
    await expect(dlg).toBeVisible()
    expect(await dlg.evaluate((el) => getComputedStyle(el).userSelect)).toBe('text')
    await expect(dlg).toContainText('Select all gates on the plot')
  })

  test('Ctrl+A selects the gates on the plot, then every gate; Delete removes them', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await boot(page)
    await addDemo(page)
    await openGating(page)
    await drawRect(page, [0.27, 0.1, 0.52, 0.26])
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await drawRect(page, [0.55, 0.5, 0.8, 0.8])
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    // A child gate on another plot of Gate 1.
    await page.getByTestId('tree-Gate 1').dblclick()
    await drawRect(page, [0.3, 0.3, 0.6, 0.6])
    await expect(page.getByTestId('tree-Gate 3')).toBeVisible()
    await page.getByText('All events', { exact: true }).first().click()
    await page.getByTestId('gate-hitarea').focus()

    await page.keyboard.press('Control+a')
    await expect(page.getByTestId('gate-multi')).toContainText('2 gates selected')
    await expect(page.getByTestId('tree-Gate 1')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('tree-Gate 2')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('tree-Gate 3')).toHaveAttribute('aria-selected', 'false')
    expect(await selection(page)).toBe('')

    await page.keyboard.press('Control+a')
    await expect(page.getByTestId('gate-multi')).toContainText('3 gates selected')
    await expect(page.getByTestId('tree-Gate 3')).toHaveAttribute('aria-selected', 'true')

    // Escape clears the selection, not the tool.
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('gate-multi')).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 3')).toHaveAttribute('aria-selected', 'false')

    // Select the two on the plot again and delete them together (Gate 1 takes its child along).
    await page.getByTestId('gate-hitarea').focus()
    await page.keyboard.press('Control+a')
    await expect(page.getByTestId('gate-multi')).toContainText('2 gates selected')
    await page.keyboard.press('Delete')
    const dlg = page.getByTestId('confirm-dialog')
    await expect(dlg).toContainText('Delete 3 gates?')
    await page.getByTestId('confirm-ok').click()
    await expect(page.getByTestId('toast')).toContainText('Deleted 3 gates')
    await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 2')).toHaveCount(0)
    // one undo brings all of it back
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
  })

  test('arrow keys nudge every selected gate; copy, cut and paste do not reach the browser', async ({
    page,
  }) => {
    await boot(page)
    await addDemo(page)
    await openGating(page)
    await drawRect(page, [0.27, 0.1, 0.52, 0.26])
    await drawRect(page, [0.55, 0.5, 0.8, 0.8])
    const hit = page.getByTestId('gate-hitarea')
    await hit.focus()
    await page.keyboard.press('Control+a')
    await expect(page.getByTestId('gate-multi')).toContainText('2 gates selected')
    const rects = page.locator('rect.fs-g-gate')
    const before = await rects.evaluateAll((els) => els.map((e) => e.getAttribute('x')))
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
    const after = await rects.evaluateAll((els) => els.map((e) => e.getAttribute('x')))
    expect(after.length).toBe(2)
    for (let i = 0; i < 2; i++) expect(Number(after[i])).toBeGreaterThan(Number(before[i]) + 20)
    for (const type of ['copy', 'cut', 'paste']) {
      const prevented = await hit.evaluate((el, t) => {
        const ev = new Event(t, { bubbles: true, cancelable: true })
        el.dispatchEvent(ev)
        return ev.defaultPrevented
      }, type)
      expect(prevented, type).toBe(true)
    }
  })

  test('Ctrl+A in the workspace selects every sample; Escape then the tool in Gating', async ({
    page,
  }) => {
    await boot(page)
    await addDemo(page, 'a.fcs')
    await addDemo(page, 'b.fcs')
    await page
      .getByRole('row', { name: /^Select a / })
      .first()
      .click()
    await page.keyboard.press('Control+a')
    expect(await selection(page)).toBe('')
    await expect(page.getByRole('row', { selected: true })).toHaveCount(2)
    await openGating(page)
    await drawRect(page, [0.27, 0.1, 0.52, 0.26])
    await page.getByTestId('tool-rect').click()
    await page.getByTestId('gate-hitarea').focus()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tool-rect')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true')
  })
})
