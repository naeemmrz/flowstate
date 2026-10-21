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
  // at 1440 px the plot sits beside the matrix, square and fully on screen
  const box = await single.boundingBox()
  const tbl = await page.locator('.fsx-matrix-scroll').boundingBox()
  expect(box?.width ?? 0).toBeGreaterThan(300)
  expect(Math.abs((box?.width ?? 0) - (box?.height ?? 0))).toBeLessThan(2)
  expect(box?.x ?? 0).toBeGreaterThan((tbl?.x ?? 0) + (tbl?.width ?? 0) - 1)
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(1000)
  await shoot(page, 'comp-single-before', single)
  const before = await pixels(single)
  await cell.fill('60')
  await expect.poll(() => pixels(single), { timeout: 20_000 }).not.toBe(before)
  await shoot(page, 'comp-single-after', single)

  await page.getByRole('button', { name: 'All plots', exact: true }).click()
  const grid = page.getByRole('region', { name: 'All detector pairs' })
  const mini = grid.getByRole('button').first().locator('canvas')
  // small multiples draw once in view (beside the matrix they already are): compare with an empty canvas
  await mini.scrollIntoViewIfNeeded()
  const blank = await mini.evaluate((el) => {
    const c = document.createElement('canvas')
    c.width = (el as HTMLCanvasElement).width
    c.height = (el as HTMLCanvasElement).height
    return c.toDataURL()
  })
  await expect.poll(() => pixels(mini), { timeout: 20_000 }).not.toBe(blank)
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  // the grid sits beside the matrix and starts above the fold
  const gridBox = await grid.boundingBox()
  const tblBox = await page.locator('.fsx-matrix-scroll').boundingBox()
  expect(gridBox?.x ?? 0).toBeGreaterThan((tblBox?.x ?? 0) + (tblBox?.width ?? 0) - 1)
  expect(gridBox?.y ?? 2000).toBeLessThan(1000)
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

test('a singular matrix cannot be applied; typed values are validated', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.setViewportSize({ width: 1440, height: 1000 })
  await openCompensation(page)
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  const override = page.getByRole('checkbox', { name: 'Override acquisition matrix' })
  const c01 = matrix.locator('input[data-cell="0-1"]')
  const c10 = matrix.locator('input[data-cell="1-0"]')

  // decimal comma, letters rejected with a message, unusual values flagged
  await c01.fill('0,5')
  await expect(c01).toHaveValue('0,5')
  await c01.blur()
  await expect(c01).toHaveValue('0.5')
  await c01.fill('abc')
  await expect(page.getByTestId('cell-error')).toContainText('"abc" is not a number')
  await c01.blur()
  await expect(c01).toHaveValue('0.5')
  await c01.fill('250')
  await expect(page.getByText('1 unusual value')).toBeVisible()

  // keyboard: arrows move between editable cells, skipping the diagonal; Enter moves down
  await c01.focus()
  await page.keyboard.press('ArrowDown')
  await expect(matrix.locator('input[data-cell="2-1"]')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(c01).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(c01).toBeFocused()
  await c01.blur()
  await c01.focus()
  await page.keyboard.press('ArrowRight')
  await expect(matrix.locator('input[data-cell="0-2"]')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(matrix.locator('input[data-cell="1-2"]')).toBeFocused()

  // a pasted matrix with two equal rows is singular: the override is disabled with the reason
  const dets = await matrix.locator('thead .fsx-det').allInnerTexts()
  const n = dets.length
  const block = (equal: boolean) =>
    Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) =>
        equal && i < 2 ? (j < 2 ? '100' : '0') : i === j ? '100' : '0',
      ).join(','),
    )
  await page.getByRole('button', { name: 'Paste…' }).click()
  await page.getByLabel('Matrix text').fill([dets.join(','), ...block(true)].join('\n'))
  await page.getByRole('button', { name: 'Add matrix' }).click()
  await expect(page.getByText('Matrix is singular and cannot be inverted').first()).toBeVisible()
  await expect(override).toBeDisabled()
  await expect(page.locator('.fsx-override')).toContainText('Cannot apply')
  await expect(page.getByTestId('comp-applied')).toContainText('Acquisition matrix')

  // an applied matrix refuses an edit that would make it singular
  await page.getByRole('button', { name: 'Paste…' }).click()
  await page.getByLabel('Matrix text').fill([dets.join(','), ...block(false)].join('\n'))
  await page.getByRole('button', { name: 'Add matrix' }).click()
  await expect(override).toBeEnabled()
  await override.check()
  await expect(page.getByTestId('comp-applied')).not.toContainText('Acquisition matrix')
  await c01.fill('100')
  await c10.fill('100')
  await expect(page.getByTestId('cell-error')).toContainText('singular')
  await c10.blur()
  await expect(c10).toHaveValue('0')
  await expect(override).toBeChecked()
  expect(errors).toEqual([])
})

test('paste asks for units and maps a headerless block; export is in percent', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await openCompensation(page)
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  const dets = await matrix.locator('thead .fsx-det').allInnerTexts()
  const n = dets.length
  const rows = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? '1' : i + 1 === j ? '0.1' : '0')).join('\t'),
  )
  await page.getByRole('button', { name: 'Paste…' }).click()
  const ta = page.getByLabel('Matrix text')
  // fractions with a header: detected as fractions, not multiplied
  await ta.fill([dets.join('\t'), ...rows].join('\n'))
  await expect(page.getByRole('radio', { name: /Fraction/ })).toBeChecked()
  await page.getByRole('radio', { name: /Percent/ }).check()
  await expect(page.getByText(/read as percent/)).toBeVisible()
  await page.getByRole('radio', { name: /Fraction/ }).check()
  await page.getByRole('button', { name: 'Add matrix' }).click()
  await expect(matrix.locator('input[data-cell="0-1"]')).toHaveValue('10')

  // a headerless block is mapped to the samples' detectors after a confirmation
  await page.getByRole('button', { name: 'Paste…' }).click()
  await page.getByLabel('Matrix text').fill(rows.join('\n'))
  await expect(page.getByText(/No detector names in this text/)).toBeVisible()
  await page.getByRole('button', { name: 'Add with these detectors' }).click()
  await expect(matrix.locator('input[data-cell="0-1"]')).toHaveValue('10')

  // empty names are refused
  const name = page.getByLabel('Matrix name')
  const before = await name.inputValue()
  await name.fill('')
  await expect(page.getByText('A matrix needs a name')).toBeVisible()
  await name.blur()
  await expect(name).toHaveValue(before)

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export matrix as CSV' }).click(),
  ])
  const fs = await import('node:fs')
  const csv = fs.readFileSync((await dl.path()) as string, 'utf8').split('\n')
  expect(csv[0]).toMatch(/^# .*percent/)
  expect(csv[2]).toMatch(/,100,10,/)
  expect(errors).toEqual([])
})

test('read-only acquisition cells pick the plotted pair; the tree moves with arrow keys', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await openCompensation(page)
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  const td = matrix.locator('input[data-cell="1-2"]').locator('xpath=..')
  await td.click()
  await expect(td).toHaveAttribute('data-active', 'true')
  const dets = await matrix.locator('thead .fsx-det').allInnerTexts()
  await expect(page.locator('.fsx-comp-plot h3')).toContainText(`${dets[1]}`)
  await expect(page.locator('.fsx-comp-plot h3')).toContainText(`${dets[2]}`)

  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  const acq = tree.getByRole('button', { name: /^Acquisition matrix/ })
  await acq.focus()
  await page.keyboard.press('ArrowDown')
  await expect(tree.getByRole('button', { name: /^\d{8}_edited/ })).toBeFocused()
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await page.keyboard.press('ArrowUp')
  await expect(acq).toBeFocused()
  await expect(page.getByLabel('Matrix name')).toHaveCount(0)
})

const panel = path.resolve(import.meta.dirname, '../../../demo/beta/data/panel_donor1.fcs')
for (const [w, h] of [
  [1280, 720],
  [1920, 1080],
] as const) {
  test(`18-detector editor keeps the plot beside the matrix at ${w}x${h}`, async ({ page }) => {
    test.skip(!(await import('node:fs')).existsSync(panel), 'panel_donor1.fcs not present')
    test.setTimeout(120_000)
    await page.setViewportSize({ width: w, height: h })
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByTestId('fcs-input').setInputFiles(panel)
    await expect(page.getByRole('row', { name: /^Select panel_donor1/ })).toBeVisible({
      timeout: 60_000,
    })
    await page.keyboard.press('3')
    const matrix = page.getByRole('table', { name: 'Spillover matrix' })
    await expect(matrix).toBeVisible()
    await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
    const plot = page.locator('.fsx-pair canvas')
    await expect(plot).toHaveAttribute('data-version', /[1-9]/, { timeout: 60_000 })
    const pb = await plot.boundingBox()
    const scroller = await page.locator('.fsx-matrix-scroll').boundingBox()
    // two columns; the plot is entirely on screen
    expect(pb?.x ?? 0).toBeGreaterThan((scroller?.x ?? 0) + (scroller?.width ?? 0) - 1)
    expect((pb?.y ?? 0) + (pb?.height ?? 0)).toBeLessThanOrEqual(h)
    // compact cells
    const cell = await matrix.locator('input[data-cell="0-1"]').boundingBox()
    expect(cell?.width ?? 0).toBeLessThanOrEqual(46)
    await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 60_000 })
    if (shots) {
      await page.waitForTimeout(1500)
      await page.screenshot({ path: path.join(shots, `comp-18det-${w}x${h}.png`) })
    }
  })
}
