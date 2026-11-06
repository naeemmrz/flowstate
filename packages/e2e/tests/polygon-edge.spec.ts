import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

// A polygon around a population that hugs the axes (lymphocytes on FSC/SSC) stays as drawn; only a
// vertex clicked outside the plot frame runs the gate on beyond the axis.
test('a polygon near the axis is not opened; one clicked outside the frame is', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('2')
  await page.getByRole('button', { name: '1 plot' }).click()
  const plot = page.locator('.fs-g-plot').first()
  await expect(plot).toBeVisible()
  await page.waitForTimeout(1500)
  const bb = await plot.boundingBox()
  if (!bb) throw new Error('no plot')
  const at = (fx: number, fy: number): [number, number] => [
    bb.x + bb.width * fx,
    bb.y + bb.height * fy,
  ]
  const draw = async (pts: [number, number][]) => {
    await page.keyboard.press('p')
    for (const [fx, fy] of pts) {
      const [x, y] = at(fx, fy)
      await page.mouse.move(x, y)
      await page.mouse.click(x, y)
    }
    const [x0, y0] = at(...(pts[0] as [number, number]))
    await page.mouse.click(x0, y0)
  }
  // near the bottom edge but inside the frame
  await draw([
    [0.2, 0.925],
    [0.4, 0.925],
    [0.4, 0.7],
    [0.2, 0.7],
  ])
  await expect(page.getByText('Drawn to the axis limit')).toHaveCount(0)
  await expect(page.getByText('4 vertices')).toBeVisible()
  await page.keyboard.press('Delete')
  await expect(page.getByText('Deleted Gate 1')).toBeVisible()
  await page.keyboard.press('Escape')
  // a vertex outside the frame (left of the y axis)
  await draw([
    [0.06, 0.5],
    [0.06, 0.3],
    [0.3, 0.3],
    [0.3, 0.5],
  ])
  await expect(page.getByText(/Drawn to the axis limit/)).toBeVisible()
  // the open stretch is marked on the plot, like an open rectangle side
  await expect(plot.getByTestId('open-side')).toHaveCount(1)
  await expect(plot.getByTestId('open-side')).toHaveAttribute('data-side', 'w')
  // and can be closed again in one step
  await page.getByRole('button', { name: 'Close at the axis' }).click()
  await expect(page.getByText(/Drawn to the axis limit/)).toHaveCount(0)
  await expect(plot.getByTestId('open-side')).toHaveCount(0)
  await expect(page.getByText('4 vertices')).toBeVisible()
})
