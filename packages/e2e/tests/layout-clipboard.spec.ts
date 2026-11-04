import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

// A copied plot goes to the system clipboard as a PNG too, so it pastes into PowerPoint or Word.
test('Ctrl+C on a layout plot puts a picture on the clipboard and still pastes in the layout', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([
      { name: 'demo_pbmc.fcs', mimeType: 'application/octet-stream', buffer: readFileSync(DEMO) },
    ])
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByTestId('layout-create').click()
  const plot = page.getByTestId('layout-item-plot')
  await expect(plot).toBeVisible()
  await plot.click()
  await page.keyboard.press('Control+c')
  await expect(
    page.getByText(/paste in FlowState, or as a picture in PowerPoint or Word/),
  ).toBeVisible({ timeout: 30_000 })
  const info = await page.evaluate(async () => {
    const items = await navigator.clipboard.read()
    const first = items[0]
    if (!first) return null
    const type = first.types.find((t) => t === 'image/png')
    if (!type) return { types: [...first.types] }
    const blob = await first.getType(type)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return { types: [...first.types], size: bytes.length, magic: [...bytes.slice(1, 4)] }
  })
  expect(info?.types).toContain('image/png')
  expect(info?.size).toBeGreaterThan(2000)
  // PNG signature: "PNG"
  expect(info?.magic).toEqual([80, 78, 71])
  // the layout's own paste still works
  const before = await page.getByTestId('layout-item-plot').count()
  await page.keyboard.press('Control+v')
  await expect(page.getByTestId('layout-item-plot')).toHaveCount(before + 1)
})
