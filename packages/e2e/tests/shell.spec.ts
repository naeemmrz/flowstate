import { expect, test } from '@playwright/test'

test('shell renders, palette opens, Rust engine answers', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })

  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  await page.keyboard.type('hello')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('toast')).toContainText('Hello, FlowState!')
})
