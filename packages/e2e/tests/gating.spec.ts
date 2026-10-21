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

/** Pick the plot's parameters with the X / Y keys. */
async function setAxes(page: Page, x: string, y: string) {
  for (const [key, name] of [
    ['x', x],
    ['y', y],
  ] as const) {
    await page.keyboard.press(key)
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill(name)
    await page.keyboard.press('Enter')
  }
  await expect(page.getByLabel(new RegExp(`^X axis: ${x}`))).toBeVisible()
  await expect(page.getByLabel(new RegExp(`^Y axis: ${y}`))).toBeVisible()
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

    // Drill in: the population opens on the axes it was gated on; pick marker axes.
    await page.getByTestId('tree-Gate 1').dblclick()
    await expect(page.getByLabel(/^X axis: FSC-A/)).toBeVisible()
    await setAxes(page, 'CD3', 'CD4')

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
    // Gate the lymphocyte cloud, drill in to the marker plot (log), gate a rectangle there.
    await page.getByTestId('tool-rect').click()
    const a = await at(page, 0.27, 0.1)
    const b = await at(page, 0.52, 0.26)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await page.getByTestId('tree-Gate 1').dblclick()
    await setAxes(page, 'CD3', 'CD4')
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

    // Switch the X axis scale from log to arcsinh.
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
  const rect = async (page: Page, fx0: number, fy0: number, fx1: number, fy1: number) => {
    await page.getByTestId('tool-rect').click()
    const a = await at(page, fx0, fy0)
    const b = await at(page, fx1, fy1)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
  }
  const level = (page: Page, name: string) =>
    page.getByTestId(`tree-${name}`).getAttribute('aria-level')

  test('boolean gates: OR of two populations, NOT of one', async ({ page }) => {
    await loadDemo(page)
    await rect(page, 0.27, 0.1, 0.52, 0.26)
    await rect(page, 0.6, 0.4, 0.9, 0.8)
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBeGreaterThan(0)
    const g1 = await treeCount(page, 'Gate 1')
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(0)
    const g2 = await treeCount(page, 'Gate 2')

    await page.getByRole('button', { name: /Combine populations/ }).click()
    const form = page.getByRole('form', { name: 'Boolean gate' })
    await form.getByRole('button', { name: 'OR' }).click()
    await form.getByLabel('Gate 1').check()
    await form.getByLabel('Gate 2').check()
    await form.getByLabel('Boolean gate name').fill('Either')
    await form.getByRole('button', { name: 'Create gate' }).click()
    await expect.poll(() => treeCount(page, 'Either'), { timeout: 15_000 }).toBe(g1 + g2)

    await page.getByTestId('tree-Gate 1').click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Combine/ }).click()
    await expect(form.getByRole('button', { name: 'NOT' })).toHaveAttribute('aria-pressed', 'true')
    await form.getByRole('button', { name: 'Create gate' }).click()
    await expect.poll(() => treeCount(page, 'Not 1'), { timeout: 15_000 }).toBe(50_000 - g1)
    // One undo step removes it.
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Not 1')).toHaveCount(0)
  })

  test('copy a gate with its children and paste it onto another population; one undo step', async ({
    page,
  }) => {
    await loadDemo(page)
    await rect(page, 0.27, 0.1, 0.52, 0.26)
    await page.getByTestId('tree-Gate 1').dblclick()
    await rect(page, 0.05, 0.05, 0.95, 0.5)
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(0)
    const child = await treeCount(page, 'Gate 2')
    await page.getByTestId('tree-Gate 1').click()
    await page.keyboard.press('Control+c')
    // Paste at the root: a second copy of the subtree appears next to the original.
    await page.getByRole('treeitem', { name: /All events/ }).click()
    await page.keyboard.press('Control+v')
    await expect(page.getByTestId('tree-Gate 1 (2)')).toBeVisible()
    await expect(page.getByTestId('tree-Gate 2')).toHaveCount(2)
    await expect
      .poll(() => treeCount(page, 'Gate 1 (2)'), { timeout: 15_000 })
      .toBe(await treeCount(page, 'Gate 1'))
    const counts = page.getByTestId('tree-Gate 2').locator('.fs-g-rowcount')
    await expect(counts.nth(1)).toHaveText(child.toLocaleString('en-US'))
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Gate 1 (2)')).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 2')).toHaveCount(1)
  })

  test('drag a tree row onto another to reparent it; cycles are refused; undo', async ({
    page,
  }) => {
    await loadDemo(page)
    await rect(page, 0.2, 0.05, 0.6, 0.4)
    await rect(page, 0.3, 0.1, 0.5, 0.3)
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(0)
    const before = await treeCount(page, 'Gate 2')
    expect(await level(page, 'Gate 2')).toBe('2')
    await page.getByTestId('tree-Gate 2').dragTo(page.getByTestId('tree-Gate 1'))
    await expect.poll(() => level(page, 'Gate 2')).toBe('3')
    // Gate 2 lies inside Gate 1, so its count is unchanged.
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBe(before)
    // Gate 1 cannot move under its own child.
    await page.getByTestId('tree-Gate 1').dragTo(page.getByTestId('tree-Gate 2'))
    expect(await level(page, 'Gate 1')).toBe('2')
    await page.keyboard.press('Control+z')
    await expect.poll(() => level(page, 'Gate 2')).toBe('2')
  })

  test('"Use as default" makes the scale the default for that parameter everywhere', async ({
    page,
  }) => {
    await loadDemo(page)
    await rect(page, 0.27, 0.1, 0.52, 0.26)
    await page.getByTestId('tree-Gate 1').dblclick()
    await setAxes(page, 'CD3', 'CD4')
    await expect(page.getByLabel(/^X axis scale: Log/)).toBeVisible()
    await rect(page, 0.55, 0.6, 0.85, 0.9)
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(1000)
    const before = await treeCount(page, 'Gate 2')

    await page.getByRole('button', { name: /^X axis scale/ }).click()
    const dlg = page.getByRole('dialog', { name: 'Axis scale' })
    await expect(dlg.getByTestId('log-hint')).toContainText('Negative values are off-scale on Log')
    await dlg.getByRole('combobox').selectOption('asinh')
    await dlg.getByLabel(/Use as default for CD3/).check()
    await expect(page.getByLabel(/^X axis scale: Arcsinh/)).toBeVisible()
    await page.waitForTimeout(600)
    await page.keyboard.press('Escape')
    expect(await treeCount(page, 'Gate 2')).toBeGreaterThan(before * 0.98)
    expect(await treeCount(page, 'Gate 2')).toBeLessThan(before * 1.02)

    // Another plot that picks CD3 now opens it on the default scale (the sample's own Log is gone).
    await page.getByRole('treeitem', { name: /All events/ }).click()
    await page.keyboard.press('x')
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill('CD3')
    await page.keyboard.press('Enter')
    await expect(page.getByLabel(/^X axis scale: Arcsinh/)).toBeVisible()
  })

  test('log histogram: the off-scale pile is a marker, not the peak; Logicle switch', async ({
    page,
  }) => {
    await loadDemo(page)
    await page.keyboard.press('x')
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill('CD3')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Histogram' }).click()
    await expect(page.getByLabel(/^X axis scale: Log/)).toBeVisible()
    const pile = page.getByTestId('offscale-low')
    await expect(pile).toBeVisible()
    await expect(pile).toHaveAttribute('aria-label', /% of events below axis minimum/)
    await page.getByRole('button', { name: /^X axis scale/ }).click()
    await page.getByRole('button', { name: 'Switch to Logicle' }).click()
    await expect(page.getByLabel(/^X axis scale: Logicle/)).toBeVisible()
    await expect(pile).toHaveCount(0)
  })

  test('renaming: empty reverts with a message, duplicates warn, quadrants ask for names', async ({
    page,
  }) => {
    await loadDemo(page)
    await rect(page, 0.27, 0.1, 0.52, 0.26)
    await rect(page, 0.6, 0.4, 0.9, 0.8)
    await page.getByTestId('tree-Gate 1').click()
    await page.keyboard.press('F2')
    await page.getByLabel('Population name').fill('   ')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('toast')).toContainText('needs a name')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await page.keyboard.press('F2')
    await page.getByLabel('Population name').fill('Gate 2')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('toast')).toContainText('already called')

    // Quadrants open the name box; typing there does not trigger tool hotkeys.
    await page.getByTestId('tool-quadrant').click()
    const c = await at(page, 0.5, 0.5)
    await page.mouse.click(c.x, c.y)
    await expect(page.getByLabel('Gate name')).toBeFocused()
    await page.keyboard.type('Rpq')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Rpq')).toBeVisible()
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true')
  })

  test('deleting a gate with children offers undo; zoom is not an undo step; Ctrl+Y redoes', async ({
    page,
  }) => {
    await loadDemo(page)
    await rect(page, 0.27, 0.1, 0.52, 0.26)
    await page.getByTestId('tree-Gate 1').dblclick()
    await rect(page, 0.05, 0.05, 0.95, 0.5)
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    await page.getByTestId('zoom-in').click()
    await page.getByTestId('tree-Gate 1').click()
    await page.keyboard.press('Delete')
    await expect(page.getByTestId('gating-note')).toContainText('Deleted Gate 1 and 1 child gate')
    await page.getByTestId('gating-note').getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    // Undo past the gates: zooming never added a step.
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Gate 2')).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
    await page.keyboard.press('Control+y')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await page.keyboard.press('Control+y')
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    // The undone delete is redone too; past the end it says so.
    await page.keyboard.press('Control+y')
    await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
    await page.keyboard.press('Control+y')
    await expect(page.getByTestId('toast')).toHaveText('Nothing to redo')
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
