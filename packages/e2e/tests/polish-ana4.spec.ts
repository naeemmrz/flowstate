import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

async function rect(page: Page) {
  await page.getByTestId('tool-rect').click()
  const a = await at(page, 0.27, 0.1)
  const b = await at(page, 0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
}

test('Delete while dragging a gate is ignored and leaves no phantom undo step', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await loadDemo(page)
  await rect(page)
  const body = await at(page, 0.395, 0.18)
  await page.mouse.move(body.x, body.y)
  await page.mouse.down()
  await page.mouse.move(body.x + 20, body.y, { steps: 4 })
  await page.keyboard.press('Delete')
  await page.mouse.move(body.x + 40, body.y, { steps: 4 })
  await page.mouse.up()
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  // the drag is one edit; undoing it keeps the gate, and the next undo removes the drawing
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('toast')).toContainText('Undid: Edit gate')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('gate names: "/" is replaced and "All events" is reserved', async ({ page }) => {
  await loadDemo(page)
  await rect(page)
  await page.getByTestId('tree-Gate 1').click()
  await page.keyboard.press('F2')
  await page.getByLabel('Population name').fill('a/b')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('toast')).toContainText('separates populations')
  await expect(page.getByTestId('tree-a∕b')).toBeVisible()
  await page.keyboard.press('F2')
  await page.getByLabel('Population name').fill('All events')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('toast')).toContainText('name of the whole sample')
  await expect(page.getByTestId('tree-All events (2)')).toBeVisible()
})

test('Copy as TSV with the clipboard blocked says so and offers a download', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.addInitScript(() => {
    const deny = () =>
      Promise.reject(
        new DOMException(
          "Failed to execute 'writeText' on 'Clipboard': Write permission denied.",
          'NotAllowedError',
        ),
      )
    Object.defineProperty(navigator.clipboard, 'writeText', { value: deny })
  })
  await loadDemo(page)
  await rect(page)
  await page.getByRole('button', { name: 'Table editor', exact: true }).click()
  await page.getByRole('button', { name: /Create counts and % parent table/ }).click()
  await page.getByRole('button', { name: 'Copy as TSV' }).click()
  const toast = page.getByTestId('toast')
  await expect(toast).toContainText("Couldn't copy: the browser blocked clipboard access")
  const dl = page.waitForEvent('download')
  await page.getByTestId('toast-action').click()
  expect((await dl).suggestedFilename()).toMatch(/\.tsv$/)
  expect(errors).toEqual([])
})
