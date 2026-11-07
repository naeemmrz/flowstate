import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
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
  await page.getByRole('option', { name: /^All groups/ }).click()

  // tag column + value
  await page.getByRole('button', { name: /Add column/ }).click()
  await page.getByLabel('New column name').fill('Dose')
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
  // no spillover matrix from the file in this file: Edit matrix starts a blank one under the group
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await expect(page.getByRole('table', { name: 'Spillover matrix' })).toBeVisible()
  await expect(page.getByText('invertible', { exact: true })).toBeVisible()

  await page.getByRole('tab', { name: 'Transforms' }).click()
  await expect(page.getByRole('table', { name: 'Parameter transforms' })).toBeVisible()
  await expect(page.getByLabel('Transform of CD3')).toHaveValue('logicle')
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

test('spillover matrix from the file is applied; editing a cell recompensates without errors; table exports CSV', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(compFile)
  const row = page.getByRole('row', { name: /^Select test_comp_example/ })
  await expect(row).toBeVisible({ timeout: 30_000 })
  await expect(row).toContainText('From file')

  await page.keyboard.press('3')
  await expect(page.getByRole('button', { name: 'Use spillover from the file' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  // the tree lists the group's spillover matrix from the file, in use and read-only
  const tree = page.getByRole('list', { name: 'Compensation by group' })
  await expect(
    tree.getByRole('button', { name: /Spillover matrix from the file.*in use/ }),
  ).toBeVisible()
  const matrix = page.getByRole('table', { name: 'Spillover matrix' })
  await expect(matrix).toBeVisible()
  await expect(matrix.getByRole('textbox').nth(1)).toBeDisabled()
  // headers carry the marker/fluorophore as well as the detector
  await expect(matrix.locator('.fsx-stain').first()).toBeVisible()

  // Edit matrix opens the cells; the first change makes a dated copy, and the data keep the
  // spillover matrix from the file until override is on
  await page.getByRole('button', { name: 'Edit matrix', exact: true }).click()
  await expect(tree.getByRole('button', { name: /^\d{8}_edited/ })).toHaveCount(0)
  const cell = matrix.getByRole('textbox').nth(1)
  await cell.fill('7.5')
  await expect(cell).toHaveValue('7.5')
  await expect(page.getByLabel('Matrix name')).toHaveValue(/^\d{8}_edited$/)
  await expect(tree.getByRole('button', { name: /^\d{8}_edited/ })).toBeVisible()
  const override = page.getByRole('checkbox', { name: 'Override spillover from the file' })
  await expect(override).not.toBeChecked()
  await expect(page.getByText('1 changed', { exact: true })).toBeVisible()
  await expect(page.getByTestId('comp-applied')).toContainText('Spillover matrix from the file')
  await override.check()
  await expect(override).toBeChecked()
  await expect(page.getByTestId('comp-applied')).toContainText(/\d{8}_edited/)
  await expect(tree.getByRole('button', { name: /\d{8}_edited.*in use/ })).toBeVisible()
  // switching it off asks first
  await override.click()
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Stop using it' }).click()
  await expect(page.getByTestId('comp-applied')).toContainText('Spillover matrix from the file')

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

  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page.getByRole('button', { name: /Create counts/ }).click()
  await expect(page.getByRole('table', { name: /Counts and % parent/ })).toContainText(/\d/, {
    timeout: 30_000,
  })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /^CSV$/ }).click()
  const d = await download
  expect(d.suggestedFilename()).toBe('Counts and pct parent.csv')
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
  await page.getByRole('option', { name: /^All groups/ }).click()
  await expect(rows).toHaveCount(2)
  await expect(page.getByLabel('Select all')).not.toBeChecked()

  // ws-13: a second group with the same name is suffixed
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('treated')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /treated 2/ })).toBeVisible()
  await page.keyboard.press('Control+z')

  // ws-6: undoing "New group" while it is the filter falls back to every sample (with one group
  // left, the default group row stands for them)
  await page.getByRole('option', { name: /^Treated/ }).click()
  await page.keyboard.press('Control+z')
  await expect(page.getByRole('option', { name: /Treated/ })).toHaveCount(0)
  await expect(page.getByRole('option', { name: /All groups/ })).toHaveCount(0)
  await expect(page.getByRole('option', { name: /^All samples/ })).toHaveAttribute(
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
  await page.getByRole('option', { name: /^All groups/ }).click()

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
  await page.getByRole('option', { name: /^All samples/ }).click()
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)

  // ws-17: deleting a group with samples says where they went
  await page.getByRole('button', { name: 'Delete group Dropped' }).click()
  await expect(page.getByText('Deleted group Dropped; 1 sample moved to All samples')).toBeVisible()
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
  await expect(
    page
      .locator('figure')
      .filter({ has: page.getByTestId('gate-hitarea') })
      .getByLabel(/^X axis: .*CD3/),
  ).toBeVisible()
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(
    page
      .locator('figure')
      .filter({ has: page.getByTestId('gate-hitarea') })
      .getByLabel(/^X axis: .*CD3/),
  ).toBeVisible({ timeout: 30_000 })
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
  // keyword columns show friendly names (the raw keyword is the tooltip)
  const kwHead = (raw: string) => page.locator(`th.fsx-ws-extra[data-tip="${raw}"]`)
  await expect(kwHead('$CYT')).toContainText('Cytometer')
  await kwHead('$DATE').hover()
  await page.getByRole('button', { name: 'Remove column Date' }).click()
  await expect(kwHead('$DATE')).toHaveCount(0)
  await kwHead('$CYT').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove column Cytometer' }).click()
  await expect(kwHead('$CYT')).toHaveCount(0)

  // tag column: Enter moves down; a pasted column fills the rows
  await page.getByRole('button', { name: /Add column/ }).click()
  await page.getByLabel('New column name').fill('Dose')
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
  await page.getByRole('button', { name: /Add column/ }).click()
  await page.getByLabel('New column name').fill('Dose')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Dose 2 for demo_pbmc')).toBeVisible()

  // inspector: empty name rejected, existing tag kept, FCS version, compensation choice
  await page
    .getByRole('row', { name: /^Select test_comp_example/ })
    .locator('.fsx-name')
    .click()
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
  await page.getByRole('option', { name: /^All samples/ }).click()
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
  await expect(g1).toHaveAttribute('title', '/Gate 1 · Count')
  // a median column: the parameter picker names markers
  await page.getByLabel('Statistic', { exact: true }).selectOption('median')
  await expect(page.getByLabel('Parameter', { exact: true })).toContainText('CD3')
  await page.getByRole('button', { name: 'Add column' }).click()
  // keyword picker: search, then pick
  await page.getByRole('button', { name: 'Add keyword column' }).click()
  await page.getByLabel('Search keywords').fill('$tot')
  await page.getByRole('option', { name: '$TOT', exact: true }).click()
  await expect(page.getByRole('columnheader', { name: /\$TOT/ })).toBeVisible()

  // CSV: counts exact, other numbers at full precision (Decimals Auto; the grid rounds for reading)
  const csvOf = async (go: () => Promise<void>) => {
    const dl = page.waitForEvent('download')
    await go()
    const d = await dl
    return { name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), 'utf8') }
  }
  const wide = await csvOf(() => page.getByRole('button', { name: /^CSV$/ }).click())
  const [head, row] = wide.text.replace(/^﻿/, '').split('\n')
  expect(head).toContain('G1 n')
  for (const v of (row ?? '').split(',').slice(1, 4)) expect(Number.isFinite(Number(v))).toBe(true)
  const long = await csvOf(() => page.getByLabel('Export in another format').selectOption('long'))
  expect(long.name).toBe('Counts and pct parent_long.csv')
  const longLines = long.text.replace(/^﻿/, '').split('\n')
  expect(longLines[0]).toBe(
    'sample,population,population_name,statistic,parameter,label,value,tailored',
  )
  // a renamed column keeps its real statistic; the label has its own column
  expect(longLines.find((l) => l.includes(',G1 n,'))).toMatch(
    /^demo_pbmc,\/Gate 1,Gate 1,Count,,G1 n,\d+,$/,
  )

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
  expect(after.text.split('\n')[1]).toMatch(/^demo_pbmc,50000,,,/)
  // a renamed column of a deleted population is still marked in file headers
  expect(after.text.split('\n')[0]).toContain('G1 n (deleted)')

  // the table name cannot be emptied
  const name = page.getByLabel('Table name')
  await name.fill('')
  await name.blur()
  await expect(name).toHaveValue('Counts and % parent')
  expect(errors).toEqual([])
})

/** Files of a zip (local headers; stored or deflated entries). */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let o = 0
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const method = buf.readUInt16LE(o + 8)
    const size = buf.readUInt32LE(o + 18)
    const nameLen = buf.readUInt16LE(o + 26)
    const extra = buf.readUInt16LE(o + 28)
    const name = buf.toString('utf8', o + 30, o + 30 + nameLen)
    const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size)
    out[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8')
    o += 30 + nameLen + extra + size
  }
  return out
}

const tableReady = async (page: import('@playwright/test').Page) => {
  await ready(page)
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
}

test('tables: the template binds to the populated group, no duplicates; the list collapses', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await tableReady(page)
  // an empty group is selected in the Workspace: the table still takes the group with samples
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Empty')
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: /Empty/ }).click()
  await page.keyboard.press('4')
  await page.getByRole('button', { name: /Create counts/ }).click()
  await expect(page.getByRole('table', { name: /Counts and % parent/ })).toContainText('50,000', {
    timeout: 30_000,
  })
  const items = page.getByRole('listbox', { name: 'Tables' }).getByRole('option')
  await expect(items).toHaveCount(1)
  await expect(items.first()).not.toContainText('Empty')
  await expect(items.first()).toContainText('1 column ·')
  // a second click shows the same table
  await page.getByRole('button', { name: 'Counts and % parent', exact: true }).click()
  await expect(items).toHaveCount(1)

  // the tables list collapses and stays collapsed when coming back
  await page.getByRole('button', { name: 'Hide tables list' }).click()
  await expect(page.getByRole('listbox', { name: 'Tables' })).toBeHidden()
  await page.keyboard.press('1')
  await page.keyboard.press('4')
  await expect(page.getByRole('listbox', { name: 'Tables' })).toBeHidden()
  await page.getByRole('button', { name: 'Show tables list' }).click()
  await expect(page.getByRole('listbox', { name: 'Tables' })).toBeVisible()
  expect(errors).toEqual([])
})

test('tables: decimals change the grid and the files alike; Prism has one table per statistic', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await tableReady(page)
  await page.keyboard.press('4')
  await page.getByRole('button', { name: /Create counts/ }).click()
  await page.getByLabel('Statistic', { exact: true }).selectOption('median')
  await page.getByRole('button', { name: 'Add column' }).click()
  const table = page.getByRole('table', { name: /Counts and % parent/ })
  const median = table.getByRole('row').nth(1).getByRole('cell').nth(2)
  await expect(median).toHaveText(/\d/, { timeout: 30_000 })

  const fileOf = async (go: () => Promise<void>) => {
    const dl = page.waitForEvent('download')
    await go()
    const d = await dl
    return { name: d.suggestedFilename(), data: fs.readFileSync(await d.path()) }
  }
  const csvRow = async () => {
    const f = await fileOf(() => page.getByRole('button', { name: /^CSV$/ }).click())
    return f.data.toString('utf8').split('\n')[1]?.split(',') ?? []
  }
  for (const d of ['2', '0', '5']) {
    await page.getByLabel('Decimals').selectOption(d)
    const shown = (await median.textContent()) ?? ''
    expect(shown).toMatch(d === '0' ? /^-?\d+$/ : new RegExp(`^-?\\d+\\.\\d{${d}}$`))
    const row = await csvRow()
    expect(row[2]).toBe(shown)
    expect(row[1]).toBe('50000')
  }
  await page.getByLabel('Decimals').selectOption('auto')
  // Auto: the grid shows 4 significant digits, the file the full value
  const full = (await csvRow())[2] ?? ''
  expect(Math.abs(Number(full) - Number((await median.textContent()) ?? ''))).toBeLessThan(0.5)
  expect(Number(full)).toBeGreaterThan(0)

  // the long format keeps the statistic when the column is renamed
  await page.getByLabel('Label of column 2').fill('CD3 level')
  const long = await fileOf(() => page.getByLabel('Export in another format').selectOption('long'))
  expect(long.data.toString('utf8')).toMatch(
    /\ndemo_pbmc,All events,All events,Median,[^,]*,CD3 level,/,
  )

  // Prism: a zip with one grouped table per statistic, file names without % or spaces
  const prism = await fileOf(() =>
    page.getByLabel('Export in another format').selectOption('prism'),
  )
  expect(prism.name).toBe('Counts_and_pct_parent_prism.zip')
  const files = unzip(prism.data)
  const names = Object.keys(files)
  expect(names).toHaveLength(2)
  expect(names[0]).toBe('Counts_and_pct_parent_prism_Count.csv')
  expect(names[1]).toMatch(/^Counts_and_pct_parent_prism_Median_[A-Za-z0-9._-]+\.csv$/)
  const [h, r] = (files[names[1] as string] ?? '').replace(/^\uFEFF/, '').split('\n')
  expect(h).toBe('Population,demo_pbmc')
  expect(r).toMatch(/^CD3 level,/)
  expect(errors).toEqual([])
})

test('tables: values through a tailored gate are marked in the grid and noted in the CSV', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const fixtures = path.resolve(import.meta.dirname, '../../../fixtures')
  const diamond = (name: string) => ({
    name,
    mimeType: 'application/octet-stream',
    buffer: fs.readFileSync(path.join(fixtures, 'fcs/small/test_data_diamond_01.fcs')),
  })
  await ready(page)
  await page
    .getByTestId('fcs-input')
    .setInputFiles([diamond('diamond_A.fcs'), diamond('diamond_B.fcs')])
  await expect(page.getByRole('row', { name: /^Select diamond_B/ })).toBeVisible({
    timeout: 30_000,
  })
  // diamond_B has its own version of the quadrant gates
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(fixtures, 'wsp/tailored_quad_ties.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await review.getByRole('button', { name: /^Import into 2 samples/ }).click({ timeout: 30_000 })
  await expect(page.getByRole('table', { name: 'Verification' })).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Close' }).click()

  await page.keyboard.press('4')
  await page.getByRole('button', { name: /Create counts/ }).click()
  const table = page.getByRole('table', { name: /Counts and % parent/ })
  const rowB = table.getByRole('row').filter({ hasText: 'diamond_B' })
  const rowA = table.getByRole('row').filter({ hasText: 'diamond_A' })
  await expect(rowB.getByTestId('table-tailored').first()).toBeVisible({ timeout: 30_000 })
  await expect(rowA.getByTestId('table-tailored')).toHaveCount(0)
  await expect(rowB.locator('td[data-tailored]').first()).toHaveAttribute(
    'title',
    /^Gate tailored for this sample: /,
  )

  const dl = page.waitForEvent('download')
  await page.getByRole('button', { name: /^CSV$/ }).click()
  const csv = fs.readFileSync(await (await dl).path(), 'utf8')
  expect(csv.startsWith('\uFEFF')).toBe(false)
  // data files carry no footnote rows; the notes go to a separate text file
  expect(csv).not.toContain('†')
  expect(csv).not.toContain('\r')
  const dl2 = page.waitForEvent('download')
  await page.getByLabel('Export in another format').selectOption('notes')
  const notes = await dl2
  expect(notes.suggestedFilename()).toMatch(/_notes\.txt$/)
  const text = fs.readFileSync(await notes.path(), 'utf8')
  expect(text).toMatch(/† Gate tailored for diamond_B: /)
  expect(text).not.toContain('tailored for diamond_A')
  expect(errors).toEqual([])
})

test('two imports that overlap both end up in the import report', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const fx = (f: string) => path.resolve(import.meta.dirname, '../../../fixtures/fcs/small', f)
  await page.getByTestId('fcs-input').setInputFiles([demo, fx('fortessa_fcs30.fcs')])
  await page.getByTestId('fcs-input').setInputFiles(fx('test_comp_example.fcs'))
  for (const n of ['demo_pbmc', 'fortessa_fcs30', 'test_comp_example'])
    await expect(page.getByRole('row', { name: new RegExp(`^Select ${n}`) })).toContainText(
      'ready',
      { timeout: 60_000 },
    )
  await expect(page.getByTestId('import-status')).toHaveCount(0)
  await expect(page.getByTestId('import-report')).toContainText('Imported 3 files')
  expect(errors).toEqual([])
})

test('the status bar counts one event in the singular', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const tiny = path.resolve(import.meta.dirname, '../../../demo/beta/data/tiny_0.fcs')
  test.skip(!fs.existsSync(tiny), 'demo/beta/data/tiny_0.fcs is not generated')
  await page.getByTestId('fcs-input').setInputFiles(tiny)
  await expect(page.getByRole('row', { name: /^Select tiny_0/ })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('footer.fs-status')).toContainText('1 sample · 1 event')
  await expect(page.locator('footer.fs-status')).not.toContainText('1 events')
})

const small = (n: string) => path.resolve(import.meta.dirname, `../../../fixtures/fcs/small/${n}`)

test('move samples to another group from the row menu, the M key and the inspector', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('fcs-input')
    .setInputFiles([small('test_comp_example.fcs'), small('fortessa_fcs30.fcs')])
  await expect(page.getByTestId('import-report')).toContainText('Imported 2 files', {
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'New group', exact: true }).click()
  await page.getByLabel('New group name').fill('Stim')
  await page.keyboard.press('Enter')
  await page.getByRole('option', { name: /^All groups/ }).click()
  const groupOf = (n: RegExp) => page.getByRole('row', { name: n }).locator('.fsx-ws-groupcell')

  // right-click menu
  await page.getByRole('row', { name: /^Select test_comp_example/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to Stim' }).click()
  await expect(groupOf(/^Select test_comp_example/)).toHaveText('Stim')

  // keyboard: M, then the group's number
  await page.getByRole('row', { name: /^Select fortessa/ }).click()
  await page.keyboard.press('m')
  const dlg = page.getByTestId('move-dialog')
  await expect(dlg).toBeVisible()
  await page.keyboard.press('2')
  await expect(dlg).toHaveCount(0)
  await expect(groupOf(/^Select fortessa/)).toHaveText('Stim')
  await expect(page.getByRole('option', { name: /^Stim/ })).toContainText('2')

  // both rows selected, M, then a new group typed in the dialog
  await page.getByRole('region', { name: 'Samples', exact: true }).focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('m')
  await dlg.getByLabel('Name of a new group').fill('Later')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /^Later/ })).toContainText('2')
  // one undo puts them back and removes the new group
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+z')
  await expect(page.getByRole('option', { name: /^Later/ })).toHaveCount(0)
  await expect(groupOf(/^Select fortessa/)).toHaveText('Stim')

  // inspector: the sample's group, with a Move button
  await page.getByRole('row', { name: /^Select fortessa/ }).click()
  await expect(page.getByTestId('sample-group')).toContainText('Stim')
  await page.getByLabel('Inspector').getByRole('button', { name: 'Move to group…' }).click()
  await dlg.getByRole('button', { name: /All samples/ }).click()
  await expect(groupOf(/^Select fortessa/)).toHaveText('All samples')
  expect(errors).toEqual([])
})

test('a keyword rule makes a group, previews who moves, and sorts later imports', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('fcs-input')
    .setInputFiles([small('test_comp_example.fcs'), small('fortessa_fcs30.fcs')])
  await expect(page.getByTestId('import-report')).toContainText('Imported 2 files', {
    timeout: 30_000,
  })
  await page.getByRole('button', { name: 'Create group from a keyword rule' }).click()
  const dlg = page.getByTestId('rule-dialog')
  await dlg.getByLabel('Rule field').selectOption('name')
  await dlg.getByLabel('Rule test').selectOption('contains')
  await dlg.getByLabel('Rule value').fill('FORTESSA')
  await expect(dlg.getByTestId('rule-preview')).toContainText('1 sample matches')
  await expect(dlg.getByRole('list', { name: 'Samples that move' })).toContainText(
    'fortessa_fcs30 from All samples',
  )
  await dlg.getByLabel('Group name').fill('Fortessa')
  // an invalid regular expression is refused with a reason
  await dlg.getByLabel('Rule test').selectOption('regex')
  await dlg.getByLabel('Rule value').fill('(')
  await expect(dlg.getByTestId('rule-preview')).toContainText('Not a valid regular expression')
  await dlg.getByLabel('Rule value').fill('^fortessa')
  if (process.env.FS_SHOTS)
    await page.screenshot({ path: path.join(process.env.FS_SHOTS, 'ws-rule-dialog.png') })
  await dlg.getByRole('button', { name: 'Create group and move 1 sample' }).click()
  await expect(page.getByRole('option', { name: /^Fortessa/ })).toContainText('1')

  // a matching file imported later joins the rule group by itself
  await page.getByRole('option', { name: /^All samples/ }).click()
  await page.getByTestId('fcs-input').setInputFiles(small('fortessa_fcs30.fcs'))
  await page.getByRole('button', { name: 'Keep both' }).click()
  await expect(page.getByTestId('import-regrouped')).toContainText('1 to Fortessa', {
    timeout: 30_000,
  })
  await expect(page.getByRole('option', { name: /^Fortessa/ })).toContainText('2')

  // the group inspector shows the rule and the controls switch
  await page.getByRole('option', { name: /^Fortessa/ }).click()
  await expect(page.getByTestId('group-rule')).toContainText('Sample name matches /^fortessa/')
  await page.getByLabel('Inspector').getByLabel('Compensation controls').check()
  await expect(page.getByRole('option', { name: /^Fortessa/ })).toContainText('controls')
  expect(errors).toEqual([])
})
