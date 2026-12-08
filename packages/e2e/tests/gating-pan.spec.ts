import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('layout-single').click()
}

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

const num = (s: string) => Number(s.replace(/,/g, ''))

/** The X axis window as the axis pop-up shows it. */
async function xWindow(page: Page): Promise<[number, number]> {
  await page
    .getByLabel(/^X axis scale/)
    .first()
    .click()
  const lo = page.getByTestId('axis-range-min')
  const hi = page.getByTestId('axis-range-max')
  await expect(hi).not.toHaveValue('')
  const out: [number, number] = [num(await lo.inputValue()), num(await hi.inputValue())]
  await page.keyboard.press('Escape')
  await expect(hi).toBeHidden()
  return out
}

const count = async (page: Page, name: string) =>
  Number(
    (await page.getByTestId(`tree-${name}`).locator('.fs-g-rowcount').innerText()).replace(
      /[^0-9]/g,
      '',
    ),
  )

async function rect(page: Page, a: [number, number], b: [number, number], name: string) {
  await page.getByTestId('tool-rect').click()
  const p = await at(page, ...a)
  const q = await at(page, ...b)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(q.x, q.y, { steps: 8 })
  await page.mouse.up()
  await page.getByLabel('Gate name').fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId(`tree-${name}`)).toBeVisible()
}

test('Pan drags the view and leaves the gates where they are', async ({ page }) => {
  test.setTimeout(90_000)
  await loadDemo(page)
  await rect(page, [0.27, 0.1], [0.52, 0.26], 'Cells')
  await expect.poll(() => count(page, 'Cells'), { timeout: 15_000 }).toBeGreaterThan(0)
  const before = await count(page, 'Cells')
  const [lo, hi] = await xWindow(page)
  // H picks the hand; the plot shows a grab cursor
  await page.getByTestId('gate-hitarea').focus()
  await page.keyboard.press('h')
  await expect(page.getByTestId('tool-pan')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('gate-hitarea')).toHaveCSS('cursor', 'grab')
  // drag from the middle of the gate a fifth of the plot to the left: the gate is not moved
  const p = await at(page, 0.4, 0.18)
  const q = await at(page, 0.2, 0.18)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(q.x, q.y, { steps: 10 })
  await page.mouse.up()
  const [lo2, hi2] = await xWindow(page)
  const shift = (hi - lo) * 0.2
  expect(lo2).toBeGreaterThan(lo + shift * 0.8)
  expect(lo2).toBeLessThan(lo + shift * 1.2)
  expect(hi2 - lo2).toBeCloseTo(hi - lo, -2)
  expect(await count(page, 'Cells')).toBe(before)
  // Enter on the focused plot makes no gate with the hand
  await page.getByTestId('gate-hitarea').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Gate name')).toHaveCount(0)
  // Reset brings the opening window back
  await page.getByTestId('zoom-reset').click()
  const [lo3, hi3] = await xWindow(page)
  expect([lo3, hi3]).toEqual([lo, hi])
  // V goes back to editing
  await page.keyboard.press('v')
  await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true')
})

test('Reset after Fit returns to the window the plot opened with', async ({ page }) => {
  test.setTimeout(90_000)
  await loadDemo(page)
  await rect(page, [0.27, 0.1], [0.52, 0.26], 'Cells')
  await page.getByTestId('tree-Cells').dblclick()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible()
  const opened = await xWindow(page)
  await page.getByRole('button', { name: 'Fit', exact: true }).click()
  await expect.poll(async () => (await xWindow(page)).join()).not.toBe(opened.join())
  await page.getByTestId('zoom-reset').click()
  await expect.poll(async () => (await xWindow(page)).join()).toBe(opened.join())
})
