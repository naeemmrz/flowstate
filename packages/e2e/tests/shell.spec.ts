import path from 'node:path'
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

test('the palette covers the sticky headers of the Workspace sample table', async ({ page }) => {
  const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.locator('th.fsx-ws-namecol')).toBeVisible()

  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible()
  // Hit-testing cannot tell (the page is pointer-events: none while the dialog is open), so
  // compare the stacking directly: the sticky header cells carry their own z-index in the
  // root stacking context and used to paint over the palette, which had none.
  const z = await page.evaluate(() => {
    const zi = (el: Element | null) => Number(el && getComputedStyle(el).zIndex) || 0
    const cells = [...document.querySelectorAll('.fsx-ws-table th, .fsx-ws-table td')]
    return {
      overlay: zi(document.querySelector('.fs-palette-overlay')),
      panel: zi(document.querySelector('.fs-palette-content')),
      table: Math.max(0, ...cells.map(zi)),
    }
  })
  expect(z.overlay, JSON.stringify(z)).toBeGreaterThan(z.table)
  expect(z.panel, JSON.stringify(z)).toBeGreaterThan(z.overlay)
})

test('About is reachable from every view at a small window size; settings persist', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 620 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const nav = page.getByRole('navigation', { name: 'Primary' })
  for (const view of ['Workspace', 'Gating', 'Compensate', 'Tables', 'Layout', 'Analysis', 'QC']) {
    await nav.getByRole('button', { name: view, exact: true }).click()
    const about = nav.getByRole('button', { name: 'About', exact: true })
    await expect(about).toBeInViewport()
  }
  await nav.getByRole('button', { name: 'About', exact: true }).click()
  await expect(page.getByText('Naeem Abdul Ghafoor')).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/\bAI\b/)

  await nav.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: /^Slate/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowstate-light')
  await page.getByLabel('Events per plot').selectOption('50000')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'flowstate-light')
  await nav.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByLabel('Events per plot')).toHaveValue('50000')
})
