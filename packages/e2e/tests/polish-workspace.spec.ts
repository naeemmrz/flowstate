import { expect, test } from '@playwright/test'

test('sample data: demo first, first row focused, friendly headers, stable toolbar', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })

  // one primary import button on the empty screen
  await expect(page.locator('.fsx-ws-main .fsx-btn-primary')).toHaveCount(1)
  await expect(page.getByRole('button', { name: /Add column/ })).toBeDisabled()

  await page.getByTestId('load-samples').click()
  const rows = page.locator('.fsx-ws-table tbody tr')
  await expect(rows).toHaveCount(3, { timeout: 60_000 })
  await expect(rows.first()).toContainText('demo_pbmc')
  await expect(rows.first()).toBeFocused()

  // keyword column: friendly name, raw keyword in the tooltip
  const dateHead = page.locator('th.fsx-ws-extra').first()
  await expect(dateHead).toContainText(/date/i)
  await expect(dateHead).not.toContainText('$DATE')
  await expect(dateHead).toHaveAttribute('data-tip', '$DATE')

  // spillover matrices from the files read "From file"; the default group is in sentence case
  await expect(page.getByRole('row', { name: /^Select fortessa_fcs30/ })).toContainText('From file')
  await expect(page.getByRole('option', { name: /^All samples/ })).toBeVisible()

  // selecting a row does not move the table
  const table = page.locator('.fsx-ws-table')
  const before = await table.boundingBox()
  await page.getByRole('row', { name: /^Select test_comp_example/ }).click()
  await expect(page.getByRole('button', { name: 'Remove 1' })).toBeVisible()
  const after = await table.boundingBox()
  expect(after?.y).toBe(before?.y)

  // arrow keys move focus with the selection
  await page.keyboard.press('ArrowUp')
  await expect(page.getByRole('row', { name: /^Select fortessa_fcs30/ })).toBeFocused()

  // the inspector is one scroll region; parameter names carry their full name
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await expect(inspector.locator('.fsx-scroll')).toHaveCount(0)
  await expect(
    inspector.getByRole('table', { name: 'Parameters' }).locator('td').first(),
  ).toHaveAttribute('title', /^P1 /)
  expect(errors).toEqual([])
})
