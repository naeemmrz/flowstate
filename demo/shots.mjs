import { chromium } from '@playwright/test'

const b = await chromium.launch()
const page = await (await b.newContext({ viewport: { width: 1360, height: 820 } })).newPage()
await page.goto('http://localhost:4173/')
await page
  .getByTestId('engine-status')
  .filter({ hasText: /engine v\d/ })
  .waitFor({ timeout: 30000 })
await page.locator('input[type=file]').first().setInputFiles('../../demo/demo_pbmc.fcs')
await page.getByText('demo_pbmc').first().waitFor()
await page.getByRole('button', { name: 'Gating' }).click()
await page.waitForTimeout(1500)
const at = async (fx, fy) => {
  const r = await page.getByTestId('gate-hitarea').boundingBox()
  return [r.x + fx * r.width, r.y + (1 - fy) * r.height]
}
await page.getByTestId('tool-rect').click()
const [x0, y0] = await at(0.27, 0.1),
  [x1, y1] = await at(0.52, 0.26)
await page.mouse.move(x0, y0)
await page.mouse.down()
await page.mouse.move(x1, y1, { steps: 8 })
await page.mouse.up()
await page.keyboard.press('Enter')
await page.waitForTimeout(800)
await page.screenshot({ path: '../../demo/out/g1.png' })
await page.getByTestId('tree-Gate 1').dblclick()
await page.waitForTimeout(1500)
await page.screenshot({ path: '../../demo/out/g2.png' })
await page.getByTestId('tool-polygon').click()
for (const [fx, fy] of [
  [0.55, 0.45],
  [0.8, 0.45],
  [0.8, 0.8],
  [0.55, 0.8],
]) {
  const [x, y] = await at(fx, fy)
  await page.mouse.click(x, y)
}
await page.keyboard.press('Enter')
await page.waitForTimeout(800)
await page.keyboard.press('Control+k')
await page.keyboard.type('theme')
await page.keyboard.press('Enter')
await page.keyboard.press('Control+k')
await page.keyboard.type('theme')
await page.keyboard.press('Enter')
await page.waitForTimeout(800)
await page.screenshot({ path: '../../demo/out/g3_dark.png' })
await b.close()
