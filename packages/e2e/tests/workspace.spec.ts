import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

test('import an FCS file, organise groups, edit tags, remove and undo', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })

  await page.getByTestId('fcs-input').setInputFiles(demo)
  const row = page.getByRole('row', { name: /^Select demo_pbmc/ })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await expect(row).toContainText('50,000')
  await expect(page.getByTestId('import-report')).toContainText('Imported 1 file')

  // group: create, drag-free move via the inspector-less path is covered by unit tests; check it renders
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Treated')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /Treated/ })).toBeVisible()
  await page.getByRole('option', { name: /All groups/ }).click()

  // tag column + value
  await page.getByRole('button', { name: /Tag column/ }).click()
  await page.getByLabel('New tag name').fill('Dose')
  await page.keyboard.press('Enter')
  await page.getByLabel('Dose for demo_pbmc').fill('10')
  await expect(page.getByLabel('Dose for demo_pbmc')).toHaveValue('10')

  // inspector shows the sample
  await row.click()
  await expect(page.getByLabel('Inspector')).toContainText('50,000')

  // remove + undo
  await page.getByRole('region', { name: 'Samples', exact: true }).focus()
  await page.keyboard.press('Delete')
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible()
  expect(errors).toEqual([])
})

test('compensation and transforms views render for an imported sample', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })

  await page.keyboard.press('3')
  // no acquisition matrix in this file: Edit matrix starts a blank one under the group
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await expect(page.getByRole('table', { name: 'Spillover matrix' })).toBeVisible()
  await expect(page.getByText('invertible', { exact: true })).toBeVisible()

  await page.getByRole('tab', { name: 'Transforms' }).click()
  await expect(page.getByRole('table', { name: 'Parameter transforms' })).toBeVisible()
  await expect(page.getByLabel('Transform of CD3')).toHaveValue('log')
})

test('tables view builds a counts table', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.keyboard.press('4')
  await page.getByRole('button', { name: /Create counts/ }).click()
  await expect(page.getByRole('table', { name: /Counts and % parent/ })).toContainText('50,000', {
    timeout: 30_000,
  })
})

const compFile = path.resolve(
  import.meta.dirname,
  '../../../fixtures/fcs/small/test_comp_example.fcs',
)

test('acquisition matrix is applied; editing a cell recompensates without errors; table exports CSV', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(compFile)
  const row = page.getByRole('row', { name: /^Select test_comp_example/ })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await expect(row).toContainText('acquisition')

  await page.keyboard.press('3')
  await expect(page.getByRole('button', { name: 'Use acquisition matrix' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  // the tree lists the group's acquisition matrix, in use and read-only
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  await expect(tree.getByRole('button', { name: /Acquisition matrix.*in use/ })).toBeVisible()
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  await expect(matrix).toBeVisible()
  await expect(matrix.getByRole('textbox').nth(1)).toBeDisabled()
  // headers carry the marker/fluorophore as well as the detector
  await expect(matrix.locator('.fsx-stain').first()).toBeVisible()

  // Edit matrix makes a dated copy; the data keep the acquisition matrix until override is on
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await expect(tree.getByRole('button', { name: /^\d{8}_edited/ })).toBeVisible()
  const override = page.getByRole('checkbox', { name: 'Override acquisition matrix' })
  await expect(override).not.toBeChecked()
  const cell = matrix.getByRole('textbox').nth(1)
  await cell.fill('7.5')
  await expect(cell).toHaveValue('7.5')
  await expect(page.getByText('1 changed', { exact: true })).toBeVisible()
  await expect(page.getByTestId('comp-applied')).toContainText('Acquisition matrix')
  await override.check()
  await expect(override).toBeChecked()
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_edited/)
  await expect(tree.getByRole('button', { name: /\d{8}_edited.*in use/ })).toBeVisible()
  await override.uncheck()
  await expect(page.getByTestId('comp-applied')).toContainText('Acquisition matrix')

  // all pairs in matrix order; clicking one selects its cell
  await page.getByRole('button', { name: 'All plots', exact: true }).click()
  const grid = page.getByRole('region', { name: 'All detector pairs' })
  await expect(grid.getByRole('button').first()).toBeVisible()
  await grid.getByRole('button').nth(2).click()
  await page.getByRole('button', { name: 'Single plot', exact: true }).click()

  await page.getByRole('button', { name: 'Height', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Height', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.getByRole('img').first()).toBeVisible({ timeout: 20_000 })

  await page.getByRole('button', { name: 'Table editor' }).click()
  await page.getByRole('button', { name: /Create counts/ }).click()
  await expect(page.getByRole('table', { name: /Counts and % parent/ })).toContainText(/\d/, {
    timeout: 30_000,
  })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /^CSV$/ }).click()
  const d = await download
  expect(d.suggestedFilename()).toBe('Counts and % parent.csv')
  expect(errors).toEqual([])
})

const ready = async (page: import('@playwright/test').Page) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

test('selection follows the group filter; batch remove is one undo step; checkboxes select', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await ready(page)
  await page.getByTestId('fcs-input').setInputFiles([demo, compFile])
  const rows = page.getByRole('row', { name: /^Select (?!all)/ })
  await expect(rows).toHaveCount(2, { timeout: 30_000 })

  // row checkboxes toggle; select-all shows partial and full selection
  const all = page.getByLabel('Select all')
  await page.getByLabel('Select demo_pbmc').check()
  await expect(page.getByLabel('Select demo_pbmc')).toBeChecked()
  expect(await all.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true)
  await page.getByLabel('Select test_comp_example').check()
  await expect(all).toBeChecked()
  await page.getByLabel('Select demo_pbmc').uncheck()
  await expect(page.getByRole('button', { name: 'Remove 1' })).toBeVisible()
  await all.check()
  await expect(page.getByRole('button', { name: 'Remove 2' })).toBeVisible()

  // ws-9: removing two samples is one undo step
  await page.getByRole('button', { name: 'Remove 2' }).click()
  await expect(rows).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(rows).toHaveCount(2)

  // ws-5: a new (empty) group filter drops the selection, so Remove/Delete cannot hit hidden rows
  await all.check()
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Treated')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /Treated/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByRole('button', { name: /^Remove \d/ })).toHaveCount(0)
  await page.getByRole('option', { name: /All groups/ }).click()
  await expect(rows).toHaveCount(2)
  await expect(page.getByLabel('Select all')).not.toBeChecked()

  // ws-13: a second group with the same name is suffixed
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('treated')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /treated 2/ })).toBeVisible()
  await page.keyboard.press('Control+z')

  // ws-6: undoing "New group" while it is the filter falls back to All groups
  await page.getByRole('option', { name: /^Treated/ }).click()
  await page.keyboard.press('Control+z')
  await expect(page.getByRole('option', { name: /Treated/ })).toHaveCount(0)
  await expect(page.getByRole('option', { name: /All groups/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(rows).toHaveCount(2)
  expect(errors).toEqual([])
})

test('files dropped on a group row are imported into that group', async ({ page }) => {
  await ready(page)
  await page.getByTestId('fcs-input').setInputFiles(compFile)
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Dropped')
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: /All groups/ }).click()

  const b64 = fs.readFileSync(demo).toString('base64')
  const dt = await page.evaluateHandle((data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const t = new DataTransfer()
    t.items.add(new File([bytes], 'demo_pbmc.fcs'))
    return t
  }, b64)
  const target = page.getByRole('option', { name: /^Dropped/ })
  await target.dispatchEvent('dragover', { dataTransfer: dt })
  await target.dispatchEvent('drop', { dataTransfer: dt })
  await expect(target).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(target).toContainText('1')
  await page.getByRole('option', { name: /^All Samples/ }).click()
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)

  // ws-17: deleting a group with samples says where they went
  await page.getByRole('button', { name: 'Delete group Dropped' }).click()
  await expect(page.getByText('Deleted group Dropped; 1 sample moved to All Samples')).toBeVisible()
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible()
})

test('export uses the gate selected in the tree; axes survive a reload', async ({ page }) => {
  await ready(page)
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  const pt = (fx: number, fy: number) => ({
    x: box.x + fx * box.width,
    y: box.y + (1 - fy) * box.height,
  })
  const a = pt(0.27, 0.1)
  const b = pt(0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  const gateRow = page.getByTestId('tree-Gate 1')
  await expect(gateRow).toBeVisible()
  const count = async () =>
    Number((await gateRow.locator('.fs-g-rowcount').innerText()).replace(/[^0-9]/g, ''))
  await expect.poll(count, { timeout: 15_000 }).toBeGreaterThan(1000)
  const n = await count()
  expect(n).toBeLessThan(50_000)

  // single click selects the gate (no drill-in); the export is that population
  await page.getByRole('treeitem', { name: /^All events/ }).click()
  await gateRow.click()
  const download = page.waitForEvent('download')
  await page.keyboard.press('Control+Shift+E')
  const d = await download
  expect(d.suggestedFilename()).toBe('demo_pbmc - Gate 1.fcs')
  const bytes = fs.readFileSync(await d.path())
  const textEnd = Number(bytes.subarray(18, 26).toString('latin1'))
  const text = bytes.subarray(58, textEnd + 1).toString('latin1')
  const parts = text.slice(1).split(text[0] ?? '/')
  const kw = (k: string) => parts[parts.indexOf(k) + 1]
  expect(Number(kw('$TOT'))).toBe(n)
  expect(kw('$FIL')).toBe('demo_pbmc - Gate 1.fcs')

  // perf-15: the plot's axes are document state and survive a reload
  await page.getByRole('treeitem', { name: /^All events/ }).click()
  await page.keyboard.press('x')
  await page.getByRole('dialog', { name: 'Choose parameter' }).waitFor()
  await page.keyboard.type('CD3')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel(/^X axis: .*CD3/)).toBeVisible()
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByLabel(/^X axis: .*CD3/)).toBeVisible({ timeout: 30_000 })
})

test('workspace table: keyword columns, tags by keyboard and paste, inspector guards', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await ready(page)
  await page.getByTestId('fcs-input').setInputFiles([demo, compFile])
  await expect(page.getByRole('row', { name: /^Select (?!all)/ })).toHaveCount(2, {
    timeout: 30_000,
  })

  // keyword picker: searchable, common first; columns removable
  await page.getByRole('button', { name: 'Add keyword column' }).click()
  const pop = page.getByRole('dialog', { name: 'Keyword columns' })
  await expect(pop.getByRole('region').first()).toHaveAttribute('aria-label', 'Common')
  await page.getByLabel('Search keywords to add').fill('$cyt')
  await pop.getByRole('button', { name: '$CYT', exact: true }).click()
  await expect(page.getByRole('columnheader', { name: /\$CYT/ })).toBeVisible()
  await page.getByRole('columnheader', { name: /\$DATE/ }).hover()
  await page.getByRole('button', { name: 'Remove column $DATE' }).click()
  await expect(page.getByRole('columnheader', { name: /\$DATE/ })).toHaveCount(0)
  await page.getByRole('columnheader', { name: /\$CYT/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove column $CYT' }).click()
  await expect(page.getByRole('columnheader', { name: /\$CYT/ })).toHaveCount(0)

  // tag column: Enter moves down; a pasted column fills the rows
  await page.getByRole('button', { name: /Tag column/ }).click()
  await page.getByLabel('New tag name').fill('Dose')
  await page.keyboard.press('Enter')
  await page.getByLabel('Dose for demo_pbmc').fill('1')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Dose for test_comp_example')).toBeFocused()
  await page.getByLabel('Dose for demo_pbmc').focus()
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.setData('text/plain', '10\n20\n')
    document.activeElement?.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    )
  })
  await expect(page.getByLabel('Dose for demo_pbmc')).toHaveValue('10')
  await expect(page.getByLabel('Dose for test_comp_example')).toHaveValue('20')
  // a duplicate tag column name is suffixed
  await page.getByRole('button', { name: /Tag column/ }).click()
  await page.getByLabel('New tag name').fill('Dose')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Dose 2 for demo_pbmc')).toBeVisible()

  // inspector: empty name rejected, existing tag kept, FCS version, compensation choice
  await page.getByRole('row', { name: /^Select test_comp_example/ }).click()
  const inspector = page.getByLabel('Inspector')
  await expect(inspector).toContainText('FCS3.0')
  const name = page.locator('#ws-sample-name')
  await name.fill('')
  await expect(inspector).toContainText('A sample needs a name')
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toBeVisible()
  await name.blur()
  await expect(name).toHaveValue('test_comp_example')
  await page.getByLabel('Add tag').fill('Dose')
  await page.getByLabel('Add tag').press('Enter')
  await expect(page.getByLabel('Tag Dose', { exact: true })).toHaveValue('20')
  await expect(page.getByLabel('Tag Dose', { exact: true })).toBeFocused()
  const comp = page.getByLabel('Compensation', { exact: true })
  await expect(comp.locator('option')).toHaveCount(2)
  await comp.selectOption({ label: 'None' })
  await expect(page.getByRole('row', { name: /^Select test_comp_example/ })).toContainText(
    'matrix not applied',
  )

  // clicking a group shows the group inspector
  await page.getByRole('option', { name: /^All Samples/ }).click()
  await expect(inspector.getByRole('heading', { name: 'Group' })).toBeVisible()
  expect(errors).toEqual([])
})

test('tables: readable column names, renamed and missing columns, rounded and reshaped exports', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('dialog', (d) => void d.accept())
  await ready(page)
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  // one gate
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  await page.mouse.move(box.x + 0.27 * box.width, box.y + 0.9 * box.height)
  await page.mouse.down()
  await page.mouse.move(box.x + 0.52 * box.width, box.y + 0.74 * box.height, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()

  await page.keyboard.press('4')
  await page.getByRole('button', { name: /Create counts/ }).click()
  const table = page.getByRole('table', { name: /Counts and % parent/ })
  await expect(table).toContainText('50,000', { timeout: 30_000 })
  // inspector names read "Gate · Statistic", with the path in the tooltip
  const ids = page.getByTestId('table-column-identity')
  await expect(ids).toHaveText(['All events · Count', 'Gate 1 · Count', 'Gate 1 · % of parent'])
  // a renamed column keeps its identity as a subtitle
  await page.getByLabel('Label of column 2').fill('G1 n')
  const g1 = page.getByRole('columnheader', { name: /G1 n/ })
  await expect(g1).toContainText('Gate 1 · Count')
  await expect(g1).toHaveAttribute('title', '/Gate 1 | Count')
  // a median column: the parameter picker names markers
  await page.getByLabel('Statistic', { exact: true }).selectOption('median')
  await expect(page.getByLabel('Parameter', { exact: true })).toContainText('CD3')
  await page.getByRole('button', { name: 'Add column' }).click()
  // keyword picker: search, then pick
  await page.getByRole('button', { name: 'Add keyword column' }).click()
  await page.getByLabel('Search keywords').fill('$tot')
  await page.getByRole('option', { name: '$TOT', exact: true }).click()
  await expect(page.getByRole('columnheader', { name: /\$TOT/ })).toBeVisible()

  // CSV: counts exact, other numbers to 4 significant digits
  const csvOf = async (go: () => Promise<void>) => {
    const dl = page.waitForEvent('download')
    await go()
    const d = await dl
    return { name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), 'utf8') }
  }
  const wide = await csvOf(() => page.getByRole('button', { name: /^CSV$/ }).click())
  const [head, row] = wide.text.replace(/^﻿/, '').split('\r\n')
  expect(head).toContain('G1 n')
  for (const v of (row ?? '').split(',').slice(1, 4))
    expect(v.replace(/[.-]/g, '').replace(/^0+/, '').length).toBeLessThanOrEqual(5)
  const long = await csvOf(() => page.getByLabel('Export in another format').selectOption('long'))
  expect(long.name).toBe('Counts and % parent_long.csv')
  expect(long.text.replace(/^﻿/, '').split('\r\n')[0]).toBe(
    'sample,population,statistic,parameter,value',
  )
  const prism = await csvOf(() => page.getByLabel('Export in another format').selectOption('prism'))
  expect(prism.text.replace(/^﻿/, '').split('\r\n')[0]).toBe('Column,demo_pbmc')

  // deleting the gate keeps its columns, marked missing, with empty cells
  await page.keyboard.press('2')
  await page.getByTestId('tree-Gate 1').click()
  await page.keyboard.press('Delete')
  await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
  await page.keyboard.press('4')
  await expect(page.getByRole('columnheader')).toHaveCount(6)
  await expect(page.getByRole('columnheader', { name: /G1 n/ })).toContainText('missing population')
  await expect(ids.nth(1)).toContainText('Missing population')
  const after = await csvOf(() => page.getByRole('button', { name: /^CSV$/ }).click())
  expect(after.text.split('\r\n')[1]).toMatch(/^demo_pbmc,50000,,,/)

  // the table name cannot be emptied
  const name = page.getByLabel('Table name')
  await name.fill('')
  await name.blur()
  await expect(name).toHaveValue('Counts and % parent')
  expect(errors).toEqual([])
})
