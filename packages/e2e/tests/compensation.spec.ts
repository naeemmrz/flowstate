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
  await page.setViewportSize({ width: 1920, height: 1000 })
  await openCompensation(page)
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  // nothing is created until a value changes
  await expect(page.getByLabel('Matrix name')).toHaveCount(0)
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  const cell = matrix.getByRole('textbox').nth(1)
  await expect(cell).toBeEnabled()

  const single = page.locator('.fsx-pair canvas')
  await expect(single).toHaveAttribute('data-version', /[1-9]/, { timeout: 20_000 })
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  // at 1920 px the plot sits beside the matrix, square and fully on screen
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
  // the first change made the editable copy; the override stays off
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await expect(
    page.getByRole('checkbox', { name: 'Override spillover from the file' }),
  ).not.toBeChecked()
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
  await page.getByRole('checkbox', { name: 'Override spillover from the file' }).check()
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_edited/)
  await expect(page.getByText(/The data still use/)).toHaveCount(0)
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  const applied = await pixels(mini)
  await cell.fill('40')
  await expect.poll(() => pixels(mini), { timeout: 20_000 }).not.toBe(applied)
  expect(errors).toEqual([])
})

const fortessa = path.resolve(import.meta.dirname, '../../../fixtures/fcs/small/fortessa_fcs30.fcs')
const pressed = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).getAttribute('aria-pressed')

test('a deleted spillover matrix from the file is said to be removed and Restore from file brings it back, also after a reload', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('dialog', (d) => d.accept())
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(fortessa)
  await expect(page.getByRole('row', { name: /^Select fortessa_fcs30/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.keyboard.press('3')
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  const fileMatrix = tree.getByRole('button', { name: /^Spillover matrix from the file/ })
  await expect(fileMatrix).toBeVisible()
  expect(await pressed(page, 'Use spillover from the file')).toBe('true')
  // this file's matrix really compensates (16 % spill), unlike the identity example
  await expect(page.getByTestId('identity-note')).toHaveCount(0)
  const single = page.locator('.fsx-pair canvas')
  await expect(single).toHaveAttribute('data-version', /[1-9]/, { timeout: 20_000 })
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  const withFile = await pixels(single)

  await page.getByTestId('delete-file-matrix').click()
  await expect(fileMatrix).toHaveCount(0)
  // the view says the matrix was removed by the user, not that the file carries none
  await expect(page.getByTestId('comp-removed')).toContainText('removed from fortessa_fcs30')
  await expect(tree.getByRole('button', { name: /^All samples/ })).toContainText('removed')
  await expect(tree).toContainText('Removed: spillover matrix from the file (fortessa_fcs30)')
  await expect(page.getByText('No matrix yet')).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: 'Spillover matrix from the file removed' }),
  ).toBeVisible()
  await expect(page.getByTestId('inspector-removed')).toContainText('fortessa_fcs30')
  // the mode buttons say what the data use now
  expect(await pressed(page, 'No compensation')).toBe('true')
  expect(await pressed(page, 'Edit matrix')).toBe('false')
  await shoot(page, 'comp-removed')

  // after a reload Undo is gone; the removal is remembered and Restore from file still works
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.keyboard.press('3')
  await expect(page.getByTestId('comp-removed')).toContainText('removed from fortessa_fcs30', {
    timeout: 30_000,
  })
  // a blank matrix previews the data uncompensated: the plot differs from the file's matrix
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await expect(single).toHaveAttribute('data-version', /[1-9]/, { timeout: 20_000 })
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  await expect.poll(() => pixels(single), { timeout: 20_000 }).not.toBe(withFile)
  const uncompensated = await pixels(single)

  await page.getByTestId('restore-file-matrix').click()
  await expect(fileMatrix).toBeVisible()
  await expect(
    tree.getByRole('button', { name: /Spillover matrix from the file.*in use/ }),
  ).toBeVisible()
  await expect(page.getByTestId('comp-applied')).toContainText('Spillover matrix from the file')
  expect(await pressed(page, 'Use spillover from the file')).toBe('true')
  await expect(page.getByTestId('comp-removed')).toHaveCount(0)
  await expect(page.getByText('Updating…')).toHaveCount(0, { timeout: 20_000 })
  await expect.poll(() => pixels(single), { timeout: 20_000 }).not.toBe(uncompensated)
  // the matrix read back from the keywords is the one the file was imported with
  expect(await pixels(single)).toBe(withFile)

  // the restore is one undo step
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+z')
  await expect(fileMatrix).toHaveCount(0)
  await expect(page.getByTestId('comp-removed')).toBeVisible()
  expect(errors).toEqual([])
})

test('different file matrices in one group are named after their samples, and keep their names when one is removed', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('dialog', (d) => d.accept())
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles([compFile, fortessa])
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByRole('row', { name: /^Select fortessa_fcs30/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.keyboard.press('3')
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  const example = tree.getByRole('button', {
    name: /^Spillover matrix from the file \(test_comp_example\)/,
  })
  const fort = tree.getByRole('button', {
    name: /^Spillover matrix from the file \(fortessa_fcs30\)/,
  })
  await expect(example).toBeVisible()
  await expect(fort).toBeVisible()
  // both are in use: "Use spillover from the file" is lit, nothing is mixed
  expect(await pressed(page, 'Use spillover from the file')).toBe('true')

  await tree
    .getByRole('button', { name: /^Delete Spillover matrix from the file \(fortessa/ })
    .click()
  await expect(fort).toHaveCount(0)
  // the other keeps its name, so it is clear whose matrix went
  await expect(example).toBeVisible()
  await expect(tree).toContainText('Removed: spillover matrix from the file (fortessa_fcs30)')
  await expect(page.getByTestId('comp-removed')).toContainText('removed from fortessa_fcs30')
  // the group is mixed now: no mode button claims to be what the data use
  for (const name of ['Use spillover from the file', 'No compensation', 'Edit matrix'])
    expect(await pressed(page, name)).toBe('false')
  await shoot(page, 'comp-partial-removed')

  // the list's restore button brings it back
  await tree
    .getByRole('button', { name: /^Restore the spillover matrix from the file of fortessa/ })
    .click()
  await expect(fort).toBeVisible()
  await expect(page.getByTestId('comp-removed')).toHaveCount(0)
  expect(await pressed(page, 'Use spillover from the file')).toBe('true')
  expect(errors).toEqual([])
})

test('a double-click on a file matrix bin deletes that one only, not the next one moved under the pointer', async ({
  page,
}) => {
  page.on('dialog', (d) => d.accept())
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles([compFile, fortessa])
  await expect(page.getByRole('row', { name: /^Select fortessa_fcs30/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.keyboard.press('3')
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  const bins = tree.getByTestId('delete-file-matrix')
  await expect(bins).toHaveCount(2)
  const first = await bins.first().boundingBox()
  if (!first) throw new Error('no bin')
  await page.mouse.dblclick(first.x + first.width / 2, first.y + first.height / 2)
  await expect(bins).toHaveCount(1)
  await page.waitForTimeout(800)
  // the other matrix is still there
  await expect(bins).toHaveCount(1)
  await expect(tree).toContainText('Removed: spillover matrix from the file')
  // a later, separate click still deletes
  await bins.first().click()
  await expect(bins).toHaveCount(0)
})

test('edited matrices and the spillover matrix from the file can be deleted and restored', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('dialog', (d) => d.accept())
  await openCompensation(page)
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  const toolbar = page.getByRole('toolbar', { name: 'Matrix' })

  // the spillover matrix from the file has a bin in the list: it is removed from the samples, and
  // one undo brings it back
  const fileMatrix = tree.getByRole('button', { name: /^Spillover matrix from the file/ })
  await expect(fileMatrix).toBeVisible()
  await expect(toolbar.getByRole('button', { name: 'Delete matrix' })).toHaveCount(0)
  await page.getByTestId('delete-file-matrix').click()
  await expect(fileMatrix).toHaveCount(0)
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+z')
  await expect(fileMatrix).toBeVisible()

  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await page
    .getByRole('table', { name: 'Spillover matrix' })
    .locator('input[data-cell="0-1"]')
    .fill('1')
  const edited = tree.getByRole('button', { name: /^\d{8}_edited/ })
  await expect(edited).toBeVisible()
  const override = page.getByRole('checkbox', { name: 'Override spillover from the file' })
  await override.check()
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_edited/)

  // delete from the tree's context menu: the data go back to the spillover matrix from the file
  await edited.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete matrix' }).click()
  await expect(edited).toHaveCount(0)
  await expect(page.getByTestId('comp-applied')).toContainText('Spillover matrix from the file')
  await expect(
    tree.getByRole('button', { name: /Spillover matrix from the file.*in use/ }),
  ).toBeVisible()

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
  const override = page.getByRole('checkbox', { name: 'Override spillover from the file' })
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

  // keyboard: arrows move between editable cells, skipping the diagonal; Enter stays put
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
  await expect(matrix.locator('input[data-cell="0-2"]')).toBeFocused()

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
  await expect(page.getByTestId('comp-applied')).toContainText('Spillover matrix from the file')

  // an applied matrix refuses an edit that would make it singular (a pasted matrix is edited
  // through its copy, which is applied first)
  await page.getByRole('button', { name: 'Paste…' }).click()
  await page.getByLabel('Matrix text').fill([dets.join(','), ...block(false)].join('\n'))
  await page.getByRole('button', { name: 'Add matrix' }).click()
  await expect(override).toBeEnabled()
  await c01.fill('100')
  await expect(page.getByLabel('Matrix name')).toHaveValue(/_edited(_\d+)?$/)
  await override.check()
  await expect(page.getByTestId('comp-applied')).toContainText('_edited')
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
  const bar = page.getByRole('toolbar', { name: 'Compensation actions' })
  const barHeight = (await bar.boundingBox())?.height ?? 0
  await page.getByRole('button', { name: 'Paste…' }).click()
  const ta = page.getByLabel('Matrix text')
  // the text box explains itself: no tooltip over the controls under it
  await ta.hover()
  await page.waitForTimeout(900)
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  // fractions with a header: detected as fractions, not multiplied
  await ta.fill([dets.join('\t'), ...rows].join('\n'))
  await expect(page.getByRole('radio', { name: /Fraction/ })).toBeChecked()
  await page.getByRole('radio', { name: /Percent/ }).check()
  await expect(page.getByText(/read as percent/)).toBeVisible()
  await page.getByRole('radio', { name: /Fraction/ }).check()
  await expect(page.getByLabel('Apply to All samples')).toBeChecked()
  await shoot(page, 'comp-paste-panel')
  await page.getByRole('button', { name: 'Add matrix' }).click()
  await expect(matrix.locator('input[data-cell="0-1"]')).toHaveValue('10')
  // named after how it arrived, and in use at once; the notice does not move the content
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_pasted$/)
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_pasted/)
  await expect(page.locator('.fsx-comp-notice')).toContainText('applied to 1 sample')
  expect(await pressed(page, 'Edit matrix')).toBe('true')
  expect((await bar.boundingBox())?.height).toBe(barHeight)

  // a headerless block is mapped to the samples' detectors after a confirmation; unticked, it is
  // added without being applied
  await page.getByRole('button', { name: 'Paste…' }).click()
  await page.getByLabel('Matrix text').fill(rows.join('\n'))
  await expect(page.getByText(/No detector names in this text/)).toBeVisible()
  await page.getByLabel('Apply to All samples').uncheck()
  await page.getByRole('button', { name: 'Add with these detectors' }).click()
  await expect(matrix.locator('input[data-cell="0-1"]')).toHaveValue('10')
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_pasted_2$/)
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_pasted$/)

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
  // the example's matrix has no spill at all: the editor and the inspector say so
  await expect(page.getByTestId('identity-note')).toContainText('compensation changes nothing')
  await expect(page.getByTestId('inspector-identity')).toContainText('Identity matrix')
  await expect(page.getByTestId('matrix-size')).toContainText(`${dets.length} × ${dets.length}`)

  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await matrix.locator('input[data-cell="0-1"]').fill('3')
  await expect(page.getByTestId('identity-note')).toHaveCount(0)
  await expect(page.getByTestId('inspector-identity')).toHaveCount(0)
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  const acq = tree.getByRole('button', { name: /^Spillover matrix from the file/ })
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
  test(`18-detector editor gives the matrix room at ${w}x${h}`, async ({ page }) => {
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
    const box = page.locator('.fsx-matrix-box')
    await expect(page.getByTestId('matrix-size')).toContainText('18 × 18')
    if (w >= 1700) {
      // two columns; the plot is entirely on screen
      expect(pb?.x ?? 0).toBeGreaterThan((scroller?.x ?? 0) + (scroller?.width ?? 0) - 1)
      expect((pb?.y ?? 0) + (pb?.height ?? 0)).toBeLessThanOrEqual(h)
    } else {
      // narrower: the matrix takes the width and the plot goes under it; the columns past the
      // edge are announced, with a fade on that edge
      expect(pb?.y ?? 0).toBeGreaterThanOrEqual((scroller?.y ?? 0) + (scroller?.height ?? 0) - 1)
      expect(scroller?.width ?? 0).toBeGreaterThan(600)
      await expect(box).toHaveAttribute('data-more-right', 'true')
      await expect(page.getByTestId('matrix-size')).toContainText('more columns to the right')
      // the row headers stay put while the table scrolls sideways
      const first = matrix.locator('tbody th').first()
      const before = (await first.boundingBox())?.x ?? 0
      await page.locator('.fsx-matrix-scroll').evaluate((el) => {
        el.scrollLeft = 200
      })
      await expect(box).toHaveAttribute('data-more-right', 'true')
      expect((await first.boundingBox())?.x ?? 0).toBe(before)
    }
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

const b4 = path.resolve(import.meta.dirname, '../../../demo/beta/b4-power')
test('a matrix computed from controls is applied to the experiment groups in one step', async ({
  page,
}) => {
  const fs = await import('node:fs')
  test.skip(!fs.existsSync(path.join(b4, 'comp')), 'b4-power controls not present')
  test.setTimeout(240_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const controls = fs.readdirSync(path.join(b4, 'comp')).map((f) => path.join(b4, 'comp', f))
  const exp = ['Unstim_D1', 'Unstim_D2', 'Stim_D1', 'Stim_D2'].map((n) =>
    path.join(b4, 'data', `${n}.fcs`),
  )
  await page.getByTestId('fcs-input').setInputFiles([...controls, ...exp])
  await expect(page.getByTestId('import-report')).toContainText(
    `Imported ${controls.length + 4} files`,
    { timeout: 120_000 },
  )

  // two groups from rules on the sample name
  for (const [re, name] of [
    ['^Unstim_', 'Unstim'],
    ['^Stim_', 'Stim'],
  ]) {
    await page.getByRole('button', { name: 'Create group from a keyword rule' }).click()
    const dlg = page.getByTestId('rule-dialog')
    await dlg.getByLabel('Rule field').selectOption('name')
    await dlg.getByLabel('Rule test').selectOption('regex')
    await dlg.getByLabel('Rule value').fill(re as string)
    await dlg.getByLabel('Group name').fill(name as string)
    await expect(dlg.getByTestId('rule-preview')).toContainText('2 samples match')
    await dlg.getByRole('button', { name: 'Create group and move 2 samples' }).click()
  }

  // compute from the controls left in All samples, then apply to both experiment groups
  await page.keyboard.press('3')
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  await tree.getByRole('button', { name: /^All samples/ }).click()
  await page.getByRole('button', { name: 'From controls…' }).click()
  await page.getByRole('button', { name: /^Compute from \d+ controls/ }).click()
  const panel = page.getByRole('region', { name: 'Apply matrix to groups' })
  await expect(panel).toBeVisible({ timeout: 60_000 })
  await expect(panel.getByLabel('Apply to Unstim')).toBeChecked()
  await expect(panel.getByLabel('Apply to Stim')).toBeChecked()
  await expect(panel.getByLabel('Apply to All samples')).not.toBeChecked()
  await shoot(page, 'comp-apply-groups')
  await panel.getByRole('button', { name: 'Apply to 4 samples in 2 groups' }).click()
  await expect(panel).toHaveCount(0)

  for (const g of ['Unstim', 'Stim']) {
    await tree.getByRole('button', { name: new RegExp(`^${g}`) }).click()
    await expect(page.getByTestId('comp-applied')).toContainText('From controls')
  }
  // one named matrix, no edited copies
  await expect(tree).not.toContainText('_edited')
  await expect(page.getByTestId('override-usage')).toContainText('Used by 2 of 2 samples')

  // one undo takes both groups back
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+z')
  for (const g of ['Unstim', 'Stim']) {
    await tree.getByRole('button', { name: new RegExp(`^${g}`) }).click()
    await expect(page.getByTestId('comp-applied')).toContainText('Spillover matrix from the file')
  }
  // the controls group was marked as controls; it survives a reload with the rules
  await page.keyboard.press('1')
  await expect(page.getByRole('option', { name: /^All samples/ })).toContainText('controls')
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(page.getByRole('option', { name: /^All samples/ })).toContainText('controls', {
    timeout: 30_000,
  })
  await page.getByRole('option', { name: /^Stim/ }).click()
  await expect(page.getByTestId('group-rule')).toContainText('Sample name matches /^Stim_/')
  expect(errors).toEqual([])
})

/** Two copies of the example file in one group, so a matrix can be used by some of them. */
async function twoSamples(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(compFile)
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByTestId('fcs-input').setInputFiles(compFile)
  await page.getByRole('button', { name: 'Keep both' }).click()
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toHaveCount(2, {
    timeout: 30_000,
  })
}

test('the override is tri-state and says how many samples use the matrix', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await twoSamples(page)
  await page.keyboard.press('3')
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await page
    .getByRole('table', { name: 'Spillover matrix' })
    .locator('input[data-cell="0-1"]')
    .fill('2')
  const name = await page.getByLabel('Matrix name').inputValue()

  // one of the two samples uses it (set from the Workspace inspector)
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  await page
    .getByRole('row', { name: /^Select test_comp_example/ })
    .first()
    .click()
  await page.getByLabel('Inspector').getByLabel('Compensation', { exact: true }).selectOption({
    label: name,
  })
  await page.keyboard.press('3')
  await page
    .getByRole('list', { name: 'Compensation by group' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click()
  const box = page.getByRole('checkbox', { name: 'Override spillover from the file' })
  await expect(page.getByTestId('override-usage')).toContainText('Used by 1 of 2 samples')
  expect(await box.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true)
  await shoot(page, 'comp-override-some')
  await expect(box).not.toBeChecked()

  // from "some" a click applies it to all
  await box.click()
  await expect(page.getByTestId('override-usage')).toContainText('Used by 2 of 2 samples')
  await expect(box).toBeChecked()

  // from "all" it asks first; cancel keeps it, confirm removes it
  await box.click()
  await page.getByTestId('confirm-cancel').click()
  await expect(box).toBeChecked()
  await box.click()
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Stop using it' }).click()
  await expect(page.getByTestId('override-usage')).toContainText('Used by 0 of 2 samples')
  await expect(page.getByTestId('comp-applied')).toContainText('Spillover matrix from the file')
  // the matrix is still listed, so it can be applied again
  await expect(
    page
      .getByRole('list', { name: 'Compensation by group' })
      .getByRole('button', { name: new RegExp(`^${name}`) }),
  ).toBeVisible()
  expect(errors).toEqual([])
})

test('Import adds the matrix at once and the override applies that matrix', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await openCompensation(page)
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export matrix as CSV' }).click(),
  ])
  const fs = await import('node:fs')
  const csv = fs.readFileSync((await dl.path()) as string, 'utf8')
  const file = test.info().outputPath('lab matrix.csv')
  fs.writeFileSync(file, csv)

  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Import matrix from CSV' }).click(),
  ])
  await chooser.setFiles(file)
  // no staging step: it is listed, opened, named after the file and in use at once
  await expect(page.getByLabel('Matrix name')).toHaveValue('lab matrix')
  await expect(page.getByRole('button', { name: 'Add matrix' })).toHaveCount(0)
  await expect(
    page
      .getByRole('list', { name: 'Compensation by group' })
      .getByRole('button', { name: /^lab matrix.*in use/ }),
  ).toBeVisible()
  await expect(
    page.getByRole('checkbox', { name: 'Override spillover from the file' }),
  ).toBeChecked()
  await expect(page.getByTestId('comp-applied')).toContainText('lab matrix')
  await expect(page.getByRole('table', { name: 'Spillover matrix' })).not.toContainText('_edited')
  expect(errors).toEqual([])
})

test('at 1440 px the matrix takes the full width: all 14 columns in view, the plot under it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openCompensation(page)
  await expect(page.getByTestId('matrix-size')).toContainText('14 × 14')
  await expect(page.getByTestId('matrix-size')).not.toContainText('more columns')
  await expect(page.locator('.fsx-matrix-box')).not.toHaveAttribute('data-more-right', 'true')
  const plot = page.locator('.fsx-pair canvas')
  await expect(plot).toBeVisible({ timeout: 20_000 })
  const [pb, tb] = await Promise.all([
    plot.boundingBox(),
    page.locator('.fsx-matrix-scroll').boundingBox(),
  ])
  expect(pb?.y ?? 0).toBeGreaterThanOrEqual((tb?.y ?? 0) + (tb?.height ?? 0) - 1)
  await page.screenshot({ path: '../../demo/beta/fix17/panels17/comp-1440.png' })
})

test('editing an imported matrix makes an edited copy; Escape leaves the cell', async ({
  page,
}) => {
  await openCompensation(page)
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  const dets = await matrix.locator('thead .fsx-det').allInnerTexts()
  const rows = dets.map((_, i) => dets.map((_, j) => (i === j ? '1' : '0.1')).join('\t'))
  await page.getByRole('button', { name: 'Paste…' }).click()
  await page.getByLabel('Matrix text').fill([dets.join('\t'), ...rows].join('\n'))
  await page.getByRole('button', { name: 'Add matrix' }).click()
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_pasted$/)
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_pasted/)
  // the first change leaves the imported matrix as it came and opens an edited copy
  const cell = matrix.locator('input[data-cell="0-1"]')
  await cell.fill('20')
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await expect(cell).toHaveValue('20')
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_pasted/)
  await expect(page.locator('.fsx-comp-notice')).toContainText(/still use “\d{8}_pasted”/)
  // the copy keeps its source: it says so, and its one change shows against it, not the file
  await expect(page.getByText(/^Edited from “\d{8}_pasted”$/)).toBeVisible()
  await expect(page.getByText(/highlight changes vs “\d{8}_pasted”/)).toBeVisible()
  await expect(page.locator('.fsx-chip', { hasText: /^1 changed$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Reset to “\d{8}_pasted”$/ })).toBeVisible()
  await page
    .getByRole('list', { name: 'Compensation by group' })
    .getByRole('button', { name: /^\d{8}_pasted/ })
    .click()
  await expect(matrix.locator('input[data-cell="0-1"]')).toHaveValue('10')
  // Enter keeps the cell; Escape leaves it, so a view key switches views again
  await matrix.locator('input[data-cell="0-1"]').focus()
  await page.keyboard.press('Escape')
  await page.keyboard.press('2')
  await expect(page.getByTestId('gate-hitarea')).toBeVisible()
})
