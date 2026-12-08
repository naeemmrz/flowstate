import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { flowjoEdges } from './edgeGates'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

const openDemo = async (page: import('@playwright/test').Page) => {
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
  return { plot, at }
}

// FlowJo-style edge gates (Settings): a polygon around a population that hugs the axes
// (lymphocytes on FSC/SSC) stays as drawn; only a vertex clicked outside the plot frame runs the
// gate on beyond the axis. The default (gates stay at the axis) is tested at the end.
test.describe('FlowJo-style edge gates', () => {
  test.beforeEach(({ page }) => flowjoEdges(page))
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
    // near the bottom edge but inside the frame (placed on the frame itself: the square frame
    // sits anywhere in the plot element, depending on the window and panel widths)
    const frame = await page.getByTestId('gate-hitarea').first().boundingBox()
    if (!frame) throw new Error('no frame')
    const inFrame = (fx: number, fy: number): [number, number] => [
      (frame.x + frame.width * fx - bb.x) / bb.width,
      (frame.y + frame.height * fy - bb.y) / bb.height,
    ]
    await draw([inFrame(0.2, 0.96), inFrame(0.4, 0.96), inFrame(0.4, 0.7), inFrame(0.2, 0.7)])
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

  test('a polygon open at a plot corner closes at the axis into a rectangle', async ({ page }) => {
    test.setTimeout(90_000)
    const { plot, at } = await openDemo(page)
    await page.keyboard.press('p')
    const pts: [number, number][] = [
      [0.06, 0.93],
      [0.06, 0.5],
      [0.4, 0.5],
      [0.4, 0.93],
    ]
    for (const [fx, fy] of pts) {
      const [x, y] = at(fx, fy)
      await page.mouse.move(x, y)
      await page.mouse.click(x, y)
    }
    const [x0, y0] = at(...(pts[0] as [number, number]))
    await page.mouse.click(x0, y0)
    await expect(page.getByText(/Drawn to the axis limit/)).toBeVisible()
    // both open sides are marked
    const sides = await plot
      .getByTestId('open-side')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-side')).sort())
    expect(sides).toEqual(['s', 'w'])
    await page.getByRole('button', { name: 'Close at the axis' }).click()
    await expect(page.getByText(/Drawn to the axis limit/)).toHaveCount(0)
    await expect(plot.getByTestId('open-side')).toHaveCount(0)
    await expect(page.getByText('4 vertices')).toBeVisible()
  })

  test('double-click closes a polygon without a duplicate vertex; the hint shows while drawing', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const { plot, at } = await openDemo(page)
    await page.keyboard.press('p')
    for (const [fx, fy] of [
      [0.25, 0.8],
      [0.5, 0.8],
      [0.5, 0.5],
    ] as [number, number][]) {
      const [x, y] = at(fx, fy)
      await page.mouse.click(x, y)
    }
    await expect(plot.getByTestId('poly-hint')).toContainText('double-click')
    const [x, y] = at(0.25, 0.5)
    await page.mouse.dblclick(x, y)
    await expect(page.getByText('4 vertices')).toBeVisible()
    await expect(plot.getByTestId('poly-hint')).toHaveCount(0)
  })

  test('a polygon vertex clicked on the axis label strip is kept', async ({ page }) => {
    test.setTimeout(90_000)
    const { plot, at } = await openDemo(page)
    await page.keyboard.press('p')
    const pts: [number, number][] = [
      [0.3, 0.5],
      [0.5, 0.5],
      [0.5, 0.955],
      [0.3, 0.955],
    ]
    for (const [fx, fy] of pts) {
      const [x, y] = at(fx, fy)
      await page.mouse.click(x, y)
    }
    await page.keyboard.press('Enter')
    await expect(plot.getByTestId('gate-hitarea')).toBeVisible()
    // the bottom vertices were clamped to the frame edge (open there), so the count differs
    await expect(page.getByText(/\d+ vertices/)).toBeVisible()
    await expect(page.getByText(/Drawn to the axis limit/)).toBeVisible()
  })
})

test.describe('gates stay at the axis (default)', () => {
  test('a polygon clicked on the axis strip ends at the axis; the Inspector can include the rest', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const { plot, at } = await openDemo(page)
    await page.keyboard.press('p')
    for (const [fx, fy] of [
      [0.25, 0.6],
      [0.45, 0.6],
      [0.47, 0.955],
      [0.23, 0.955],
    ] as [number, number][]) {
      const [x, y] = at(fx, fy)
      await page.mouse.click(x, y)
    }
    await page.keyboard.press('Enter')
    await expect(page.getByText('4 vertices')).toBeVisible()
    await expect(page.getByText(/Drawn to the axis limit/)).toHaveCount(0)
    await expect(plot.getByTestId('open-side')).toHaveCount(0)
    await expect(page.getByTestId('gate-at-axis-note')).toContainText('bottom')
    // a deliberate click runs it on beyond the axis
    await page.getByTestId('gate-open-at-axis').click()
    await expect(page.getByText(/Drawn to the axis limit/)).toBeVisible()
    await expect(plot.getByTestId('open-side')).toHaveCount(1)
    await expect(page.getByTestId('gate-at-axis-note')).toHaveCount(0)
  })

  test('a rectangle dragged far past the frame stops at the axis limit', async ({ page }) => {
    test.setTimeout(90_000)
    const { at } = await openDemo(page)
    await page.keyboard.press('r')
    const [x0, y0] = at(0.5, 0.5)
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    const [x1, y1] = at(-0.1, 1.15)
    await page.mouse.move(x1, y1, { steps: 10 })
    await expect(page.getByText(/Open-ended/)).toHaveCount(0)
    await page.mouse.up()
    await page.keyboard.press('Enter')
    // closed on every side, ending at the axis limit on the left and at the bottom
    await expect(page.getByLabel('FSC-A min')).not.toHaveValue('')
    await expect(page.getByLabel('SSC-A min')).not.toHaveValue('')
    await expect(page.getByTestId('gate-at-axis-note')).toContainText('left and bottom')
  })

  test('on a zoomed view the gate stops at the frame, however far the pointer goes', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const { at } = await openDemo(page)
    await page.getByTestId('zoom-in').click()
    await page.getByTestId('zoom-in').click()
    const maxes: string[] = []
    for (const [over, name] of [
      [0.05, 'Near'],
      [0.3, 'Far'],
    ] as const) {
      await page.keyboard.press('r')
      const [x0, y0] = at(0.45, 0.55)
      await page.mouse.move(x0, y0)
      await page.mouse.down()
      const [x1, y1] = at(0.6, -over)
      await page.mouse.move(x1, y1, { steps: 8 })
      await page.mouse.up()
      await page.getByLabel('Gate name').fill(name)
      await page.keyboard.press('Enter')
      await page.getByTestId(`tree-${name}`).click()
      maxes.push(await page.getByLabel('SSC-A max').inputValue())
    }
    expect(maxes[0]).not.toBe('')
    expect(maxes[1]).toBe(maxes[0])
  })
})
