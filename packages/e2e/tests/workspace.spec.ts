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
