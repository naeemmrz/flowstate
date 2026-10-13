import path from 'node:path'
import { expect, test } from '@playwright/test'

const root = path.resolve(import.meta.dirname, '../../../fixtures')

test('import a FlowJo workspace and verify counts against FlowJo', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('fcs-input')
    .setInputFiles(path.join(root, 'fcs/small/test_data_diamond_01.fcs'))
  await expect(page.getByRole('row', { name: /^Select test_data_diamond_01/ })).toBeVisible({
    timeout: 30_000,
  })

  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/simple_diamond_example_quad_gate.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('matched by')
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()

  const summary = page.getByTestId('wsp-summary')
  await expect(summary).toBeVisible({ timeout: 60_000 })
  await expect(summary).toContainText('0 differ')
  await expect(page.getByRole('table', { name: 'Verification' })).toContainText('(all events)')
  expect(errors).toEqual([])
})

test('a workspace whose FCS file is missing says so and cannot import', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/test_data_diamond_biex_rect.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('needs FCS file')
  await expect(review.getByRole('button', { name: /^Import into 0 samples/ })).toBeDisabled()
})

for (const [wsp, fcs, populations] of [
  ['test_data_diamond_biex_rect', 'test_data_diamond_01.fcs', 'upper_right'],
  ['test_data_diamond_asinh_rect', 'test_data_diamond_01.fcs', 'upper_right'],
  ['single_ellipse_51_events', 'data_set_simple_line_100.fcs', 'ellipse1'],
] as const) {
  test(`FlowState counts equal FlowJo's for ${wsp}`, async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByTestId('fcs-input').setInputFiles(path.join(root, 'fcs/small', fcs))
    await expect(
      page.getByRole('row', { name: new RegExp(`^Select ${fcs.replace('.fcs', '')}`) }),
    ).toBeVisible({
      timeout: 30_000,
    })
    await page.getByTestId('wsp-input').setInputFiles(path.join(root, `wsp/${wsp}.wsp`))
    const review = page.getByRole('region', { name: 'FlowJo import review' })
    await expect(review).toBeVisible({ timeout: 30_000 })
    await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
    const table = page.getByRole('table', { name: 'Verification' })
    await expect(table).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('wsp-summary')).toContainText('2 exact')
    await expect(page.getByTestId('wsp-summary')).toContainText('0 differ')
    await expect(table).toContainText(populations)
  })
}
