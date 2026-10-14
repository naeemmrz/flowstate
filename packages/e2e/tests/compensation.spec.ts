import path from 'node:path'
import { expect, type Locator, type Page, test } from '@playwright/test'

const compFile = path.resolve(
  import.meta.dirname,
  '../../../fixtures/fcs/small/test_comp_example.fcs',
)
// Set FS_SHOTS to a directory to keep screenshots of the layout.
const shots = process.env.FS_SHOTS

const shoot = async (page: Page, name: string, at?: Locator) => {
  if (!shots) return
  await at?.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1500)
  await page.screenshot({ path: path.join(shots, `${name}.png`) })
}

/** The canvas pixels, once a plot has drawn. */
const pixels = (c: Locator) => c.evaluate((el) => (el as HTMLCanvasElement).toDataURL())

async function openCompensation(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(compFile)
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.keyboard.press('3')
  await expect(page.getByRole('table', { name: 'Spillover matrix' })).toBeVisible()
}

test('editing a matrix cell redraws the single and all-pairs previews', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.setViewportSize({ width: 1440, height: 1000 })
  await openCompensation(page)
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  // the override stays off: the preview still shows the matrix being edited
  await expect(
    page.getByRole('checkbox', { name: 'Override acquisition matrix' }),
  ).not.toBeChecked()
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  const cell = matrix.getByRole('textbox').nth(1)

  const single = page.locator('.fsx-pair canvas')
  await expect(single).toHaveAttribute('data-version', /[1-9]/, { timeout: 20_000 })
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  // the single plot fills its panel instead of a fixed 340 px
  const box = await single.boundingBox()
  expect(box?.width ?? 0).toBeGreaterThan(400)
  expect(Math.abs((box?.width ?? 0) - (box?.height ?? 0))).toBeLessThan(2)
  await shoot(page, 'comp-single-before', single)
  const before = await pixels(single)
  await cell.fill('60')
  await expect.poll(() => pixels(single), { timeout: 20_000 }).not.toBe(before)
  await shoot(page, 'comp-single-after', single)

  await page.getByRole('button', { name: 'All plots', exact: true }).click()
  const grid = page.getByRole('region', { name: 'All detector pairs' })
  const mini = grid.getByRole('button').first().locator('canvas')
  // small multiples draw once scrolled into view
  const blank = await pixels(mini)
  await mini.scrollIntoViewIfNeeded()
  await expect.poll(() => pixels(mini), { timeout: 20_000 }).not.toBe(blank)
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  // the grid spans the width under the matrix and has no scroll bar of its own
  const gridBox = await grid.boundingBox()
  const scroller = grid.locator('.fsx-pairgrid-scroll')
  const inner = await scroller.evaluate((el) => ({
    over: el.scrollHeight - el.clientHeight,
    overflowY: getComputedStyle(el).overflowY,
    width: el.scrollWidth,
  }))
  expect(inner.over).toBeLessThanOrEqual(1)
  expect(inner.overflowY).not.toBe('auto')
  expect(inner.width).toBeGreaterThan((gridBox?.width ?? 0) * 0.8)
  const miniBefore = await pixels(mini)
  await cell.fill('5')
  await expect.poll(() => pixels(mini), { timeout: 20_000 }).not.toBe(miniBefore)
  await shoot(page, 'comp-all', grid)

  // with the override on the plots read the data themselves, recompensated on every edit
  await page.getByRole('checkbox', { name: 'Override acquisition matrix' }).check()
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_edited/)
  await expect(page.getByText(/The data still use/)).toHaveCount(0)
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  const applied = await pixels(mini)
  await cell.fill('40')
  await expect.poll(() => pixels(mini), { timeout: 20_000 }).not.toBe(applied)
  expect(errors).toEqual([])
})

test('edited matrices can be deleted and restored; the acquisition matrix cannot', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('dialog', (d) => d.accept())
  await openCompensation(page)
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  const toolbar = page.getByRole('toolbar', { name: 'Matrix' })

  // acquisition matrix: no delete anywhere
  await expect(tree.getByRole('button', { name: /^Acquisition matrix/ })).toBeVisible()
  await expect(tree.getByRole('button', { name: /^Delete Acquisition matrix/ })).toHaveCount(0)
  await expect(toolbar.getByRole('button', { name: 'Delete matrix' })).toHaveCount(0)
  await tree.getByRole('button', { name: /^Acquisition matrix/ }).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Delete matrix' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  const edited = tree.getByRole('button', { name: /^\d{8}_edited/ })
  await expect(edited).toBeVisible()
  const override = page.getByRole('checkbox', { name: 'Override acquisition matrix' })
  await override.check()
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_edited/)

  // delete from the tree's context menu: the data go back to the acquisition matrix
  await edited.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete matrix' }).click()
  await expect(edited).toHaveCount(0)
  await expect(page.getByTestId('comp-applied')).toContainText('Acquisition matrix')
  await expect(tree.getByRole('button', { name: /Acquisition matrix.*in use/ })).toBeVisible()

  // one undo brings the matrix back, still applied
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+z')
  await expect(edited).toBeVisible()
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_edited/)

  // and the tree's delete button removes it too
  await tree.getByRole('button', { name: /^Delete \d{8}_edited/ }).click()
  await expect(edited).toHaveCount(0)
  expect(errors).toEqual([])
})
