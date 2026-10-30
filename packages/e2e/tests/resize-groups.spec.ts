import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

test('the analysis plot and its side panel can be resized, and the sizes are remembered', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Analysis', exact: true }).click()
  await page.getByRole('button', { name: /^FlowSOM/ }).click()
  const form = page.getByRole('form')
  for (const m of ['FSC-A', 'SSC-A', 'Live'])
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
  for (const m of ['CD3', 'CD4', 'CD8', 'CD19', 'CD14'])
    await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
  const som = page.getByRole('form', { name: /FlowSOM settings/ })
  await som.getByLabel('Events per sample').fill('3000')
  await som.getByLabel('Grid width').fill('4')
  await som.getByLabel('Grid height').fill('4')
  await som.getByLabel('Metaclusters').fill('5')
  await som.getByRole('button', { name: 'Run' }).click()
  const res = page.getByRole('region', { name: 'Results of FlowSOM 1' })
  await expect(res).toBeVisible({ timeout: 120_000 })

  const plot = res.locator('.fs-an-plotwrap')
  const h0 = (await plot.boundingBox())?.height ?? 0
  const grip = res.getByRole('separator', { name: 'Resize plot height' })
  await grip.focus()
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await expect.poll(async () => (await plot.boundingBox())?.height ?? 0).toBeGreaterThan(h0 + 100)
  const gb = await grip.boundingBox()
  if (!gb) throw new Error('no grip')
  await page.mouse.move(gb.x + gb.width / 2, gb.y + 4)
  await page.mouse.down()
  await page.mouse.move(gb.x + gb.width / 2, gb.y - 120, { steps: 6 })
  await page.mouse.up()
  const h1 = (await plot.boundingBox())?.height ?? 0
  expect(h1).toBeLessThan(h0 + 100)

  const side = res.getByRole('separator', { name: 'Resize results panel' })
  const w0 = (await res.locator('.fs-an-side').boundingBox())?.width ?? 0
  await side.focus()
  await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Shift+ArrowLeft')
  await expect
    .poll(async () => (await res.locator('.fs-an-side').boundingBox())?.width ?? 0)
    .toBeGreaterThan(w0 + 40)

  const stored = await page.evaluate(() => localStorage.getItem('fs.an.plotH'))
  expect(Number(stored)).toBeGreaterThan(240)
  await side.dblclick()
  await expect
    .poll(async () => Math.round((await res.locator('.fs-an-side').boundingBox())?.width ?? 0))
    .toBeLessThanOrEqual(Math.round(w0) + 2)
})

test('the Gating sample list has no group headers when there is one group', async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('load-samples').click()
  await expect(page.locator('.fsx-ws-count')).toHaveText('3 samples')
  // one group: no headers
  await page.keyboard.press('2')
  await expect(page.locator('.fs-g-grouphead')).toHaveCount(0)
})
