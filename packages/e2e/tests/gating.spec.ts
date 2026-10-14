import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
}

/** Pixel position inside the plot for a fraction (0..1) of each axis range; y=0 is the bottom. */
async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

const treeCount = async (page: Page, name: string) => {
  const row = page.getByTestId(`tree-${name}`)
  await expect(row).toBeVisible()
  const text = (await row.locator('.fs-g-rowcount').innerText()).replace(/[^0-9]/g, '')
  return Number(text)
}

test.describe('gating', () => {
  test('draw a rectangle gate, see its count, drag it and watch the count change, undo', async ({
    page,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await loadDemo(page)

    // The default plot is FSC-A vs SSC-A of all events.
    await expect(page.getByLabel(/^X axis: FSC-A/)).toBeVisible()
    await expect(page.getByLabel(/^Y axis: SSC-A/)).toBeVisible()

    // Draw a rectangle around the lymphocyte cloud.
    await page.getByTestId('tool-rect').click()
    const a = await at(page, 0.27, 0.1)
    const b = await at(page, 0.52, 0.26)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 })
    await page.mouse.move(b.x, b.y, { steps: 5 })
    await page.mouse.up()

    // Accept the default name, then check the tree.
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBeGreaterThan(30_000)
    const before = await treeCount(page, 'Gate 1')
    expect(before).toBeLessThan(50_000)
    await expect(page.getByTestId('stat-count')).toHaveText(/\d/)

    // Drag the gate body to the right: counts must change while/after dragging.
    const body = await at(page, 0.395, 0.18)
    await page.mouse.move(body.x, body.y)
    await page.mouse.down()
    await page.mouse.move(body.x + 60, body.y, { steps: 6 })
    // Counts follow the gate while the button is still held.
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(before)
    const mid = await treeCount(page, 'Gate 1')
    await page.mouse.move(body.x + 140, body.y, { steps: 6 })
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(mid)
    await page.mouse.up()
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(before)

    // One drag is one undo step.
    await page.keyboard.press('Control+z')
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBe(before)

    expect(errors).toEqual([])
  })

  test('polygon gate, drill into the population, quadrant gate creates four populations', async ({
    page,
  }) => {
    await loadDemo(page)
    await page.getByTestId('tool-polygon').click()
    for (const [fx, fy] of [
      [0.25, 0.08],
      [0.55, 0.08],
      [0.55, 0.3],
      [0.25, 0.3],
    ] as const) {
      const p = await at(page, fx, fy)
      await page.mouse.click(p.x, p.y)
    }
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBeGreaterThan(25_000)

    // Drill in: the plot now shows the population with marker axes.
    await page.getByTestId('tree-Gate 1').dblclick()
    await expect(page.getByLabel(/^X axis: CD3/)).toBeVisible()

    await page.getByTestId('tool-quadrant').click()
    const c = await at(page, 0.5, 0.5)
    await page.mouse.click(c.x, c.y)
    for (const q of ['Q1 (UL)', 'Q2 (UR)', 'Q3 (LR)', 'Q4 (LL)']) {
      await expect(page.getByTestId(`tree-${q}`)).toBeVisible()
    }
    // The four quadrants partition the parent (events exactly on the split aside).
    const parent = await treeCount(page, 'Gate 1')
    const sum = (
      await Promise.all(['Q1 (UL)', 'Q2 (UR)', 'Q3 (LR)', 'Q4 (LL)'].map((q) => treeCount(page, q)))
    ).reduce((x, y) => x + y, 0)
    expect(Math.abs(sum - parent)).toBeLessThanOrEqual(5)
  })

  test('axis picker changes the parameter; X key opens it', async ({ page }) => {
    await loadDemo(page)
    await page.keyboard.press('x')
    await expect(page.getByRole('dialog', { name: 'Choose parameter' })).toBeVisible()
    await page.keyboard.type('CD19')
    await page.keyboard.press('Enter')
    await expect(page.getByLabel(/^X axis: CD19/)).toBeVisible()
  })

  test('histogram range gate and ellipse gate', async ({ page }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Histogram' }).click()
    await expect(page.getByLabel(/^Y axis: % of max/)).toBeVisible()
    await page.getByTestId('tool-range').click()
    const a = await at(page, 0.2, 0.5)
    const b = await at(page, 0.62, 0.5)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBeGreaterThan(30_000)

    await page.getByRole('button', { name: 'Density' }).click()
    await page.getByTestId('tool-ellipse').click()
    const c = await at(page, 0.25, 0.08)
    const d = await at(page, 0.5, 0.28)
    await page.mouse.move(c.x, c.y)
    await page.mouse.down()
    await page.mouse.move(d.x, d.y, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(20_000)
  })

  test('changing an axis scale keeps gates selecting the same events', async ({ page }) => {
    await loadDemo(page)
    // Gate the lymphocyte cloud, drill in to the marker plot (logicle), gate a rectangle there.
    await page.getByTestId('tool-rect').click()
    const a = await at(page, 0.27, 0.1)
    const b = await at(page, 0.52, 0.26)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await page.getByTestId('tree-Gate 1').dblclick()
    await expect(page.getByLabel(/^X axis: CD3/)).toBeVisible()
    await page.getByTestId('tool-rect').click()
    const c = await at(page, 0.55, 0.6)
    const d = await at(page, 0.85, 0.9)
    await page.mouse.move(c.x, c.y)
    await page.mouse.down()
    await page.mouse.move(d.x, d.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(1000)
    const before = await treeCount(page, 'Gate 2')

    // Switch the X axis scale from logicle to arcsinh.
    await page.getByRole('button', { name: /^X axis scale/ }).click()
    await page
      .getByRole('dialog', { name: 'Axis scale' })
      .getByRole('combobox')
      .selectOption('asinh')
    await expect(page.getByLabel(/^X axis scale: Arcsinh/)).toBeVisible()
    await page.waitForTimeout(800)
    await page.keyboard.press('Escape')
    await expect
      .poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 })
      .toBeGreaterThan(before * 0.98)
    expect(await treeCount(page, 'Gate 2')).toBeLessThan(before * 1.02)
  })

  test('context menu converts a rectangle to a polygon; magnetic tool wraps a population', async ({
    page,
  }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await loadDemo(page)
    await expect(page.getByLabel('Maximum events per plot')).toHaveValue('1000000')

    await page.getByTestId('tool-rect').click()
    const a = await at(page, 0.27, 0.1)
    const b = await at(page, 0.52, 0.26)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 8 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()

    const body = await at(page, 0.395, 0.18)
    await page.mouse.click(body.x, body.y, { button: 'right' })
    await page.getByRole('menuitem', { name: 'Convert to polygon' }).click()
    await expect(page.locator('circle.fs-g-handle')).toHaveCount(4)

    await page.getByTestId('tool-magnetic').click()
    const c = await at(page, 0.7, 0.5)
    await page.mouse.click(c.x, c.y)
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    expect(await page.locator('circle.fs-g-handle').count()).toBeGreaterThan(30)
    expect(errors).toEqual([])
  })
  test('ctrl/shift-click in the tree switches to a plot grid; a plain click returns to one plot', async ({
    page,
  }) => {
    await loadDemo(page)
    const draw = async (fx0: number, fy0: number, fx1: number, fy1: number) => {
      await page.getByTestId('tool-rect').click()
      const a = await at(page, fx0, fy0)
      const b = await at(page, fx1, fy1)
      await page.mouse.move(a.x, a.y)
      await page.mouse.down()
      await page.mouse.move(b.x, b.y, { steps: 8 })
      await page.mouse.up()
      await page.keyboard.press('Enter')
    }
    await draw(0.27, 0.1, 0.52, 0.26)
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await draw(0.6, 0.4, 0.9, 0.8)
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    await expect(page.getByTestId('gating-multi')).toHaveCount(0)

    // Ctrl+click adds populations: the stage becomes a grid with one plot per selection.
    await page.getByTestId('tree-Gate 1').click({ modifiers: ['Control'] })
    await expect(page.getByTestId('gating-multi-cell')).toHaveCount(2)
    await page.getByTestId('tree-Gate 2').click({ modifiers: ['Control'] })
    await expect(page.getByTestId('gating-multi-cell')).toHaveCount(3)
    // Ctrl+click again removes one.
    await page.getByTestId('tree-Gate 2').click({ modifiers: ['Control'] })
    await expect(page.getByTestId('gating-multi-cell')).toHaveCount(2)

    // Shift+click selects the whole range from the last click.
    await page.getByTestId('tree-Gate 1').click({ modifiers: ['Control'] })
    await page.getByTestId('tree-Gate 2').click({ modifiers: ['Shift'] })
    await expect(page.getByTestId('gating-multi-cell')).toHaveCount(2)

    // A plain click goes back to the single large plot.
    await page.getByTestId('tree-Gate 1').click()
    await expect(page.getByTestId('gating-multi')).toHaveCount(0)
    await expect(page.getByTestId('gate-hitarea')).toBeVisible()
  })
  test.describe('at 1280x720', () => {
    test.use({ viewport: { width: 1280, height: 720 } })
    const xr = async (page: Page) => {
      const v = await page.locator('figure.fs-g-plot').first().getAttribute('data-xrange')
      const [a, b] = (v ?? '').split(',').map(Number)
      return { lo: a as number, w: (b as number) - (a as number) }
    }
    test('the plot is square and fits the stage; buttons, keys and ctrl+wheel zoom it', async ({
      page,
    }) => {
      await loadDemo(page)
      const canvas = page.locator('canvas.fs-g-canvas')
      await expect(canvas).toBeVisible()
      const cb = await canvas.boundingBox()
      if (!cb) throw new Error('no canvas')
      expect(Math.abs(cb.width - cb.height)).toBeLessThan(2)
      expect(cb.y + cb.height).toBeLessThan(720)
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(
        720,
      )

      await expect.poll(async () => (await xr(page)).w).toBeGreaterThan(0)
      const r0 = await xr(page)
      await page.getByTestId('zoom-in').click()
      await expect.poll(async () => (await xr(page)).w).toBeCloseTo(r0.w / 1.25, -1)
      await page.keyboard.press('Control+=')
      await expect.poll(async () => (await xr(page)).w).toBeCloseTo(r0.w / 1.25 ** 2, -1)
      await page.keyboard.press('Control+-')
      await expect.poll(async () => (await xr(page)).w).toBeCloseTo(r0.w / 1.25, -1)
      // ctrl+wheel near the left edge zooms in around the pointer: the left end barely moves.
      const before = await xr(page)
      await page.mouse.move(cb.x + 5, cb.y + cb.height / 2)
      await page.keyboard.down('Control')
      await page.mouse.wheel(0, -200)
      await page.keyboard.up('Control')
      await expect.poll(async () => (await xr(page)).w).toBeLessThan(before.w * 0.9)
      const after = await xr(page)
      expect(Math.abs(after.lo - before.lo)).toBeLessThan(before.w * 0.05)
      await page.keyboard.press('Control+0')
      await expect.poll(async () => (await xr(page)).w).toBeCloseTo(r0.w, -1)
    })
    test('the plot grid scrolls so every selected population is reachable', async ({ page }) => {
      await loadDemo(page)
      const draw = async (fx0: number, fy0: number, fx1: number, fy1: number) => {
        await page.getByTestId('tool-rect').click()
        const a = await at(page, fx0, fy0)
        const b = await at(page, fx1, fy1)
        await page.mouse.move(a.x, a.y)
        await page.mouse.down()
        await page.mouse.move(b.x, b.y, { steps: 8 })
        await page.mouse.up()
        await page.keyboard.press('Enter')
      }
      await draw(0.1, 0.1, 0.3, 0.3)
      await draw(0.4, 0.1, 0.6, 0.3)
      await draw(0.7, 0.1, 0.9, 0.3)
      await draw(0.1, 0.6, 0.3, 0.9)
      for (const g of ['Gate 1', 'Gate 2', 'Gate 3', 'Gate 4'])
        await page.getByTestId(`tree-${g}`).click({ modifiers: ['Control'] })
      const cells = page.getByTestId('gating-multi-cell')
      await expect(cells).toHaveCount(5)
      await expect(cells.last()).not.toBeInViewport()
      const first = await cells.first().boundingBox()
      if (!first) throw new Error('no cell')
      await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2)
      await page.mouse.wheel(0, 3000)
      await expect(cells.last()).toBeInViewport()
    })
  })
})
