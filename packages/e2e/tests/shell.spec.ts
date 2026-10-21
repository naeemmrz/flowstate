import { expect, test } from '@playwright/test'

test('shell renders, engine starts, palette runs a command', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })

  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  await page.keyboard.type('open settings')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
})

test('About is reachable from every view at a small window size; settings persist', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 620 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const nav = page.getByRole('navigation', { name: 'Primary' })
  for (const view of [
    'Workspace',
    'Gating',
    'Compensation & transforms',
    'Table editor',
    'Layout editor',
    'Advanced analysis',
    'QC & CyTOF',
  ]) {
    await nav.getByRole('button', { name: view, exact: true }).click()
    const about = nav.getByRole('button', { name: 'About', exact: true })
    await expect(about).toBeInViewport()
  }
  await nav.getByRole('button', { name: 'About', exact: true }).click()
  await expect(page.getByText('Naeem Abdul Ghafoor')).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/\bAI\b/)

  await nav.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: /^FlowState Light/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowstate-light')
  await page.getByLabel('Events per plot').selectOption('50000')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowstate-light')
  await nav.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Events per plot')).toHaveValue('50000')
})
