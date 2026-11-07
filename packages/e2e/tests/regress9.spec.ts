import path from 'node:path'
import { expect, test } from '@playwright/test'

const DEMO = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

test('Workspace keyword and tag columns are part of the project: kept after a reload, one undo step', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toContainText('ready', {
    timeout: 30_000,
  })
  const kwHead = (raw: string) => page.locator(`th.fsx-ws-extra[data-tip="${raw}"]`)

  await page.getByRole('button', { name: 'Add keyword column' }).click()
  await page.getByLabel('Search keywords to add').fill('$cyt')
  await page
    .getByRole('dialog', { name: 'Keyword columns' })
    .getByRole('button', { name: '$CYT', exact: true })
    .click()
  await expect(kwHead('$CYT')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Add column/ }).click()
  await page.getByLabel('New column name').fill('Well')
  await page.keyboard.press('Enter')
  await page.getByLabel('Well for demo_pbmc').fill('E01')
  await page.keyboard.press('Enter')

  // autosave, then a reload restores the columns with the samples
  await expect(page.getByText(/Autosaved/)).toBeVisible({ timeout: 15_000 })
  await page.reload()
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(kwHead('$DATE')).toBeVisible()
  await expect(kwHead('$CYT')).toBeVisible()
  await expect(page.getByLabel('Well for demo_pbmc')).toHaveValue('E01')

  // removing a column is one undoable step
  await kwHead('$CYT').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove column Cytometer' }).click()
  await expect(kwHead('$CYT')).toHaveCount(0)
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('ControlOrMeta+z')
  await expect(kwHead('$CYT')).toBeVisible()
})
