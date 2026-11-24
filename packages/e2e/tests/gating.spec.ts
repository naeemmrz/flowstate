import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import { flowjoEdges } from './edgeGates'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(DEMO)
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  // The view is ready (and its shortcuts registered) once the plot is drawn.
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

/** The active plot (the single plot, or the active cell of the grid). */
const plot = (page: Page) =>
  page.locator('figure').filter({ has: page.getByTestId('gate-hitarea') })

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
  await expect(plot(page).getByLabel(new RegExp(`^X axis: ${x}`))).toBeVisible()
  await expect(plot(page).getByLabel(new RegExp(`^Y axis: ${y}`))).toBeVisible()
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
    await expect(plot(page).getByLabel(/^X axis: FSC-A/)).toBeVisible()
    await expect(plot(page).getByLabel(/^Y axis: SSC-A/)).toBeVisible()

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
    const step1 = await at(page, 0.475, 0.18)
    const step2 = await at(page, 0.575, 0.18)
    await page.mouse.move(step1.x, body.y, { steps: 6 })
    // Counts follow the gate while the button is still held.
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(before)
    const mid = await treeCount(page, 'Gate 1')
    await page.mouse.move(step2.x, body.y, { steps: 6 })
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(mid)
    await page.mouse.up()
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(before)

    // One drag is one undo step.
    await page.keyboard.press('Control+z')
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBe(before)

    expect(errors).toEqual([])
  })

  // Phenotype names from the axis markers (CD3 x, CD4 y), clockwise from upper-left.
  const QUADS = ['CD3− CD4+', 'CD3+ CD4+', 'CD3+ CD4−', 'CD3− CD4−']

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
    await expect(plot(page).getByLabel(/^X axis: FSC-A/)).toBeVisible()
    await setAxes(page, 'CD3', 'CD4')

    await page.getByTestId('tool-quadrant').click()
    const c = await at(page, 0.5, 0.5)
    await page.mouse.click(c.x, c.y)
    for (const q of QUADS) {
      await expect(page.getByTestId(`tree-${q}`)).toBeVisible()
    }
    // The four quadrants partition the parent (events exactly on the split aside).
    const parent = await treeCount(page, 'Gate 1')
    const sum = (await Promise.all(QUADS.map((q) => treeCount(page, q)))).reduce((x, y) => x + y, 0)
    expect(Math.abs(sum - parent)).toBeLessThanOrEqual(5)
  })

  test('axis picker changes the parameter; X key opens it', async ({ page }) => {
    await loadDemo(page)
    await page.keyboard.press('x')
    await expect(page.getByRole('dialog', { name: 'Choose parameter' })).toBeVisible()
    await page.keyboard.type('CD19')
    await page.keyboard.press('Enter')
    await expect(plot(page).getByLabel(/^X axis: CD19/)).toBeVisible()
  })

  test('histogram range gate and ellipse gate', async ({ page }) => {
    await loadDemo(page)
    await page.getByRole('button', { name: 'Histogram' }).click()
    await expect(plot(page).getByLabel(/^Y axis: % of max/)).toBeVisible()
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
    await plot(page)
      .getByRole('button', { name: /^X axis scale/ })
      .click()
    await page
      .getByRole('dialog', { name: 'Axis scale' })
      .getByRole('combobox')
      .selectOption('asinh')
    await expect(plot(page).getByLabel(/^X axis scale: Asinh/)).toBeVisible()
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
    await expect(page.getByLabel('Maximum events per plot')).toHaveValue('1,000,000')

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
  test('ctrl/shift-click in the tree picks the grid plots; a plain click returns to the default grid', async ({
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
    const cells = page.getByTestId('gating-multi-cell')
    await draw(0.27, 0.1, 0.52, 0.26)
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await draw(0.6, 0.4, 0.9, 0.8)
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    // Default grid: All events plus its two child populations.
    await expect(cells).toHaveCount(3)

    // Ctrl+click adds populations: one plot per selection.
    await page.getByTestId('tree-Gate 1').click({ modifiers: ['Control'] })
    await expect(cells).toHaveCount(2)
    await expect(page.getByTestId('gating-multi-empty')).toHaveCount(2)
    await page.getByTestId('tree-Gate 2').click({ modifiers: ['Control'] })
    await expect(cells).toHaveCount(3)
    // Ctrl+click again removes one.
    await page.getByTestId('tree-Gate 2').click({ modifiers: ['Control'] })
    await expect(cells).toHaveCount(2)

    // Shift+click selects the whole range from the last click.
    await page.getByTestId('tree-Gate 1').click({ modifiers: ['Control'] })
    await page.getByTestId('tree-Gate 2').click({ modifiers: ['Shift'] })
    await expect(cells).toHaveCount(2)

    // A plain click goes back to the default grid; "1 plot" gives the single large plot.
    await page.getByTestId('tree-Gate 1').click()
    await expect(cells).toHaveCount(3)
    await page.getByTestId('layout-single').click()
    await expect(page.getByTestId('gating-multi')).toHaveCount(0)
    await expect(page.getByTestId('gate-hitarea')).toBeVisible()
    // Ctrl+click still makes a grid in single-plot mode.
    await page.getByTestId('tree-Gate 2').click({ modifiers: ['Control'] })
    await expect(cells).toHaveCount(2)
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
    await form.getByRole('checkbox', { name: 'Gate 1', exact: true }).check()
    await form.getByRole('checkbox', { name: 'Gate 2', exact: true }).check()
    await expect(form.getByTestId('bool-expr')).toHaveText('Gate 1 OR Gate 2')
    await form.getByLabel('Boolean gate name').fill('Either')
    await form.getByRole('button', { name: 'Create gate' }).click()
    await expect.poll(() => treeCount(page, 'Either'), { timeout: 15_000 }).toBe(g1 + g2)

    await page.getByTestId('tree-Gate 1').click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Combine/ }).click()
    await expect(form.getByRole('button', { name: 'NOT', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await form.getByRole('button', { name: 'Create gate' }).click()
    await expect.poll(() => treeCount(page, 'Not 1'), { timeout: 15_000 }).toBe(50_000 - g1)
    // One undo step removes it.
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Not 1')).toHaveCount(0)

    // AND with a per-operand NOT: Gate 1 AND NOT Gate 2 (they do not overlap, so all of Gate 1).
    await page.getByRole('button', { name: /Combine populations/ }).click()
    await form.getByRole('button', { name: 'AND', exact: true }).click()
    await form.getByRole('checkbox', { name: 'Gate 1', exact: true }).check()
    await form.getByRole('checkbox', { name: 'Gate 2', exact: true }).check()
    await form.getByRole('button', { name: 'Use NOT Gate 2' }).click()
    await expect(form.getByTestId('bool-expr')).toHaveText('Gate 1 AND NOT Gate 2')
    await form.getByRole('button', { name: 'Create gate' }).click()
    await expect.poll(() => treeCount(page, 'And 1'), { timeout: 15_000 }).toBe(g1)
    await expect(page.getByTestId('bool-expr')).toHaveText('/Gate 1 AND NOT /Gate 2')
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
    // Pasted under another parent, a gate still gets a name no other gate has (b3-flow-10).
    await page.getByTestId('tree-Gate 2').click()
    await page.keyboard.press('Control+c')
    await page.getByRole('treeitem', { name: /All events/ }).click()
    await page.keyboard.press('Control+v')
    await expect(page.getByTestId('tree-Gate 2 (2)')).toBeVisible()
    await expect(page.getByTestId('toast')).toContainText('Pasted Gate 2 (2) into All events')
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
    await page.addInitScript(() =>
      localStorage.setItem(
        'flowstate.settings',
        JSON.stringify({ state: { fluorTransform: 'log' }, version: 3 }),
      ),
    )
    await loadDemo(page)
    await rect(page, 0.27, 0.1, 0.52, 0.26)
    await page.getByTestId('tree-Gate 1').dblclick()
    await setAxes(page, 'CD3', 'CD4')
    await expect(plot(page).getByLabel(/^X axis scale: Log/)).toBeVisible()
    await rect(page, 0.55, 0.6, 0.85, 0.9)
    await expect.poll(() => treeCount(page, 'Gate 2'), { timeout: 15_000 }).toBeGreaterThan(1000)
    const before = await treeCount(page, 'Gate 2')

    await plot(page)
      .getByRole('button', { name: /^X axis scale/ })
      .click()
    const dlg = page.getByRole('dialog', { name: 'Axis scale' })
    await expect(dlg.getByTestId('log-hint')).toContainText('Negative values are off-scale on Log')
    await dlg.getByRole('combobox').selectOption('asinh')
    await dlg.getByLabel(/Use as default for CD3/).check()
    await expect(plot(page).getByLabel(/^X axis scale: Asinh/)).toBeVisible()
    await page.waitForTimeout(600)
    await page.keyboard.press('Escape')
    expect(await treeCount(page, 'Gate 2')).toBeGreaterThan(before * 0.98)
    expect(await treeCount(page, 'Gate 2')).toBeLessThan(before * 1.02)

    // Another plot that picks CD3 now opens it on the default scale (the sample's own Log is gone).
    await page.getByRole('treeitem', { name: /All events/ }).click()
    await page.keyboard.press('x')
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill('CD3')
    await page.keyboard.press('Enter')
    await expect(plot(page).getByLabel(/^X axis scale: Asinh/)).toBeVisible()
  })

  test('log histogram: the off-scale pile is a marker, not the peak; Logicle switch', async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        'flowstate.settings',
        JSON.stringify({ state: { fluorTransform: 'log' }, version: 3 }),
      ),
    )
    await loadDemo(page)
    await page.keyboard.press('x')
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill('CD3')
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Histogram' }).click()
    await expect(plot(page).getByLabel(/^X axis scale: Log/)).toBeVisible()
    const pile = page.getByTestId('offscale-low')
    await expect(pile).toBeVisible()
    await expect(pile).toHaveAttribute('aria-label', /% of events below axis minimum/)
    await plot(page)
      .getByRole('button', { name: /^X axis scale/ })
      .click()
    await page.getByRole('button', { name: 'Switch to Logicle' }).click()
    await expect(plot(page).getByLabel(/^X axis scale: Logicle/)).toBeVisible()
    await expect(pile).toHaveCount(0)
  })

  test('log density: events piled on the axis floor are an edge marker, not a hot stripe', async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        'flowstate.settings',
        JSON.stringify({ state: { fluorTransform: 'log' }, version: 3 }),
      ),
    )
    await loadDemo(page)
    await setAxes(page, 'CD3', 'CD4')
    await expect(plot(page).getByLabel(/^X axis scale: Log/)).toBeVisible()
    const pile = page.getByTestId('offscale-x-low')
    await expect(pile).toBeVisible({ timeout: 15_000 })
    await expect(pile).toHaveAttribute('aria-label', /^X: .*% of events below axis minimum/)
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
    // A sibling's name is refused: nothing is renamed (b4-regress-N4).
    await expect(page.getByTestId('toast')).toContainText('kept “Gate 1”')
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    await expect(page.getByTestId('tree-Gate 2')).toHaveCount(1)

    // Quadrants open the name box; typing there does not trigger tool hotkeys.
    await page.getByTestId('tool-quadrant').click()
    const c = await at(page, 0.5, 0.5)
    await page.mouse.click(c.x, c.y)
    await expect(page.getByLabel('Gate name')).toBeFocused()
    await page.keyboard.type('Rpq')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Rpq')).toBeVisible()
    await expect(page.getByTestId('tool-select')).toHaveAttribute('aria-pressed', 'true')

    // A tool key right after drawing picks the tool; it does not rename the fresh gate.
    await page.getByTestId('tool-rect').click()
    const a = await at(page, 0.2, 0.2)
    const b = await at(page, 0.35, 0.35)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 5 })
    await page.mouse.up()
    await expect(page.getByLabel('Gate name')).toBeFocused()
    await page.keyboard.press('p')
    await expect(page.getByTestId('tool-polygon')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByLabel('Gate name')).toHaveCount(0)
    await expect(page.getByTestId(/^tree-p$/)).toHaveCount(0)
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
    // A gate with children always asks (b4-power-15); Cancel has the focus, so Enter keeps it.
    const dlg = page.getByTestId('confirm-dialog')
    await expect(dlg).toContainText('Delete Gate 1 and its 1 child gate?')
    await expect(page.getByTestId('confirm-cancel')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dlg).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 2')).toBeVisible()
    await page.getByTestId('tree-Gate 1').click()
    await page.keyboard.press('Delete')
    await page.getByTestId('confirm-ok').click()
    await expect(page.getByTestId('toast')).toContainText('Deleted Gate 1 and 1 child gate')
    await page.getByTestId('toast-action').click()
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
      await page.getByTestId('layout-single').click()
      const canvas = page.locator('canvas.fs-g-canvas:not(.fs-g-backgate)')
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

test.describe('gating: default grid and gates outside the view', () => {
  test.use({ viewport: { width: 1920, height: 1080 } })
  const rectGate = async (page: Page, fx0: number, fy0: number, fx1: number, fy1: number) => {
    await page.getByTestId('tool-rect').click()
    const a = await at(page, fx0, fy0)
    const b = await at(page, fx1, fy1)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
  }

  test('the stage is a 2×2 grid: the population first, its child gates next; 1 plot is remembered', async ({
    page,
  }) => {
    await loadDemo(page)
    const cells = page.getByTestId('gating-multi-cell')
    const empty = page.getByTestId('gating-multi-empty')
    await expect(cells).toHaveCount(1)
    await expect(empty).toHaveCount(3)
    await expect(empty.first()).toContainText('click a population to add it here')
    await expect(page.getByTestId('layout-grid')).toHaveAttribute('aria-pressed', 'true')

    await rectGate(page, 0.27, 0.1, 0.52, 0.26)
    await rectGate(page, 0.6, 0.4, 0.9, 0.8)
    await expect(cells).toHaveCount(3)
    await expect(empty).toHaveCount(1)
    await expect(cells.nth(0).locator('.fs-g-cellname')).toHaveText('All events')
    await expect(cells.nth(1).locator('.fs-g-cellname')).toHaveText('Gate 1')
    await expect(cells.nth(2).locator('.fs-g-cellname')).toHaveText('Gate 2')
    await expect(cells.nth(0)).toHaveAttribute('data-active', '')

    // Four plots fill their cells and fit the window without scrolling.
    for (const c of await page.locator('canvas.fs-g-canvas').all()) {
      const b = await c.boundingBox()
      if (!b) throw new Error('no canvas')
      expect(b.width).toBeGreaterThanOrEqual(b.height - 2)
      expect(b.width).toBeGreaterThan(250)
      expect(b.y + b.height).toBeLessThan(1080)
    }
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(
      1080,
    )
    await expect(empty.first()).toBeInViewport()

    // Clicking a child's plot makes it active without rearranging the grid.
    const c1 = await cells.nth(1).boundingBox()
    if (!c1) throw new Error('no cell')
    await page.mouse.click(c1.x + c1.width / 2, c1.y + c1.height / 2)
    await expect(cells.nth(1)).toHaveAttribute('data-active', '')
    await expect(cells.nth(0).locator('.fs-g-cellname')).toHaveText('All events')

    // Drilling into a population puts it first.
    await page.getByTestId('tree-Gate 1').dblclick()
    await expect(cells.nth(0).locator('.fs-g-cellname')).toHaveText('Gate 1')
    await expect(cells).toHaveCount(1)

    await page.getByTestId('layout-single').click()
    await expect(page.getByTestId('gating-multi')).toHaveCount(0)
    const saved = await page.evaluate(() => localStorage.getItem('flowstate.settings'))
    expect(saved).toContain('"gatingLayout":"single"')
  })

  test('an off-plot vertex has a handle on the border that drags it back; drags stop near the edge', async ({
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
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).toBeGreaterThan(25_000)
    const before = await treeCount(page, 'Gate 1')

    // Zoom in: the bottom vertices leave the plot.
    for (let i = 0; i < 3; i++) await page.getByTestId('zoom-in').click()
    await page.getByTestId('tree-Gate 1').click()
    const pinned = page.getByTestId('offplot-handle')
    await expect.poll(() => pinned.count()).toBeGreaterThanOrEqual(2)
    const area = await page.getByTestId('gate-hitarea').boundingBox()
    if (!area) throw new Error('no plot')
    const h = await pinned.first().boundingBox()
    if (!h) throw new Error('no handle')
    // The pinned handle sits on the plot border.
    expect(h.y + h.height / 2).toBeGreaterThan(area.y + area.height - 3)
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width * 0.3, area.y + area.height * 0.7, { steps: 6 })
    await page.mouse.up()
    await expect.poll(() => treeCount(page, 'Gate 1'), { timeout: 15_000 }).not.toBe(before)
    await expect.poll(() => pinned.count()).toBe(1)

    // A vertex dragged past the edge of the zoomed view follows the pointer (the zoom edge is not
    // the scale limit): its handle is pinned to the border, pointing at it.
    const v = page.locator('circle.fs-g-handle:not(.fs-g-handle-off)').first()
    const vb = await v.boundingBox()
    if (!vb) throw new Error('no vertex')
    await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2)
    await page.mouse.down()
    await page.mouse.move(area.x - 40, area.y + area.height * 0.5, { steps: 8 })
    await page.mouse.up()
    await expect.poll(() => pinned.count()).toBe(2)
    const p2 = await pinned.nth(0).boundingBox()
    const p3 = await pinned.nth(1).boundingBox()
    if (!p2 || !p3) throw new Error('no pinned handle')
    const onBorder = (b: { x: number; y: number; width: number; height: number }) => {
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2
      return (
        Math.abs(cx - area.x) < 3 ||
        Math.abs(cx - area.x - area.width) < 3 ||
        Math.abs(cy - area.y) < 3 ||
        Math.abs(cy - area.y - area.height) < 3
      )
    }
    expect(onBorder(p2) && onBorder(p3)).toBe(true)
  })

  test('a gate entirely outside the view is listed in a chip that brings it back', async ({
    page,
  }) => {
    await loadDemo(page)
    await rectGate(page, 0.04, 0.04, 0.14, 0.14)
    await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
    const chip = page.getByTestId('offview-chip')
    await expect(chip).toHaveCount(0)
    for (let i = 0; i < 4; i++) await page.getByTestId('zoom-in').click()
    await expect(chip).toContainText('Gate 1 is outside the view')
    await expect(page.locator('[data-gate-label]')).toHaveCount(0)

    await chip.getByRole('button', { name: 'Bring into view' }).click()
    await expect(chip).toHaveCount(0)
    await expect(page.locator('[data-gate-label]')).toHaveCount(1)

    // Undo puts it back outside; zooming out to it leaves the gate where it was.
    await page.keyboard.press('Control+z')
    await expect(chip).toContainText('Gate 1 is outside the view')
    await chip.getByRole('button', { name: 'Zoom out to it' }).click()
    await expect(chip).toHaveCount(0)
    await expect(page.locator('[data-gate-label]')).toHaveCount(1)
    // Zooming is not an edit: one more undo removes the gate itself.
    await page.keyboard.press('Control+z')
    await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
  })
})

test("the stats strip never shows a new population's name with another population's statistics", async ({
  page,
}) => {
  await loadDemo(page)
  const strip = page.getByRole('status', { name: 'Population statistics' })
  await expect(strip.getByTestId('stat-param').first()).toContainText(/median \d/, {
    timeout: 15_000,
  })
  const allEvents = (await strip.getByTestId('stat-param').allInnerTexts()).join(' | ')
  // every state the strip goes through from now on
  await page.evaluate(() => {
    const w = window as unknown as { __strip: string[] }
    w.__strip = []
    const el = document.querySelector('[aria-label="Population statistics"]')
    const snap = () => {
      const s = document.querySelector('[aria-label="Population statistics"]')
      if (!s) return
      const path = s.querySelector('.fs-g-statpath')?.textContent ?? ''
      const params = [...s.querySelectorAll('[data-testid="stat-param"]')]
        .map((p) => (p as HTMLElement).innerText)
        .join(' | ')
      w.__strip.push(`${path}§${params}`)
    }
    new MutationObserver(snap).observe(el?.parentElement ?? document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  })
  await page.getByTestId('tool-rect').click()
  const a = await at(page, 0.27, 0.1)
  const b = await at(page, 0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(strip.locator('.fs-g-statpath')).toHaveText(/Gate 1/)
  await expect(strip.getByTestId('stat-param').first()).toContainText(/median \d/, {
    timeout: 15_000,
  })
  const seen = await page.evaluate(() => (window as unknown as { __strip: string[] }).__strip)
  const stale = seen.filter((s) => s.startsWith('Gate 1') && s.endsWith(`§${allEvents}`))
  expect(stale).toEqual([])
  expect(seen.some((s) => s.startsWith('Gate 1'))).toBe(true)
  expect((await strip.getByTestId('stat-param').allInnerTexts()).join(' | ')).not.toBe(allEvents)
})

test.describe('gating round 4: open-ended edges, geometry fields', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  // these check FlowJo-style edge gates (Settings), which open at the axis on drawing
  test.beforeEach(({ page }) => flowjoEdges(page))
  const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/g4_', import.meta.url))
  /** Page position `dx` px right of the plot's left edge and `dy` px above its bottom edge. */
  const fromCorner = async (page: Page, dx: number, dy: number) => {
    const box = await page.getByTestId('gate-hitarea').boundingBox()
    if (!box) throw new Error('plot not rendered')
    return { x: box.x + dx, y: box.y + box.height - dy }
  }
  const drawFrom = async (
    page: Page,
    a: { x: number; y: number },
    b: { x: number; y: number },
    name: string,
  ) => {
    await page.getByTestId('tool-rect').click()
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 6 })
    await page.mouse.up()
    await page.getByLabel('Gate name').fill(name)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId(`tree-${name}`)).toBeVisible()
  }
  const single = async (page: Page) => {
    await loadDemo(page)
    await page.getByTestId('layout-single').click()
    await expect(page.getByTestId('gating-multi')).toHaveCount(0)
  }

  test('a gate drawn to the edge of a zoomed view keeps its values: no ±∞ (ZoomEdge, N2)', async ({
    page,
  }) => {
    await single(page)
    await page.getByTestId('zoom-in').click()
    await page.getByTestId('zoom-in').click()
    const box = await page.getByTestId('gate-hitarea').boundingBox()
    if (!box) throw new Error('no plot')
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    // 2 px inside the top-right corner of the zoomed frame
    await drawFrom(page, centre, { x: box.x + box.width - 2, y: box.y + 2 }, 'ZoomEdge')
    await page.getByTestId('tree-ZoomEdge').click()
    await expect(page.getByLabel('FSC-A max')).not.toHaveValue('')
    await expect(page.getByLabel('SSC-A max')).not.toHaveValue('')
    await expect(page.locator('[data-open]')).toHaveCount(0)
    const zoomed = await treeCount(page, 'ZoomEdge')
    // Past the zoomed edge, in the axis margin: still the value under the pointer.
    await drawFrom(page, centre, { x: box.x + box.width + 12, y: box.y - 12 }, 'PastZoom')
    await page.getByTestId('tree-PastZoom').click()
    await expect(page.getByLabel('FSC-A max')).not.toHaveValue('')
    await expect(page.getByLabel('SSC-A max')).not.toHaveValue('')
    await page.getByTestId('zoom-reset').click()
    // After the zoom is reset the gate still ends where it was drawn: the off-screen
    // granulocytes are not swallowed.
    await page.getByTestId('tree-ZoomEdge').click()
    await expect(page.getByLabel('FSC-A max')).not.toHaveValue('')
    expect(await treeCount(page, 'ZoomEdge')).toBe(zoomed)
    await page.screenshot({ path: `${SHOTS}zoomedge_reset.png` })
  })

  test('on the plot frame (or in the margin) opens a side, with a hint; 7 px inside does not', async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        'flowstate.settings',
        JSON.stringify({ state: { fluorTransform: 'log', edgeGates: 'open' }, version: 3 }),
      ),
    )
    await single(page)
    await setAxes(page, 'CD3', 'CD4')
    await expect(plot(page).getByLabel(/^X axis scale: Log/)).toBeVisible()
    const end = await at(page, 0.62, 0.62)
    // b3-flow-1: a corner drag that ends on the frame (a gate merely touching the axis stays closed)
    const a = await fromCorner(page, 1, 1)
    await page.getByTestId('tool-rect').click()
    await page.mouse.move(end.x, end.y)
    await page.mouse.down()
    await page.mouse.move(a.x, a.y, { steps: 6 })
    // While in the snap zone the zone is shown and a hint says what the gate will include.
    await expect(page.getByTestId('open-hint')).toHaveText(
      'Open-ended: includes everything to the left and everything below',
    )
    await expect(page.getByTestId('open-snap-zone').first()).toBeVisible()
    await page.screenshot({ path: `${SHOTS}snapzone_drag.png` })
    await page.mouse.up()
    await expect(page.getByTestId('open-hint')).toHaveCount(0)
    await page.getByLabel('Gate name').fill('LiveA')
    await page.keyboard.press('Enter')
    // Released in the axis margin, outside the frame.
    await drawFrom(page, end, await fromCorner(page, -12, -12), 'LiveB')
    // Started in the axis margin.
    await drawFrom(page, await fromCorner(page, -10, -10), end, 'LiveC')
    // Near the axis but not on the frame: closed.
    await drawFrom(page, await fromCorner(page, 7, 7), end, 'Inner')
    await expect.poll(() => treeCount(page, 'LiveA'), { timeout: 15_000 }).toBeGreaterThan(0)
    const liveA = await treeCount(page, 'LiveA')
    await expect.poll(() => treeCount(page, 'LiveB'), { timeout: 15_000 }).toBe(liveA)
    await expect.poll(() => treeCount(page, 'LiveC'), { timeout: 15_000 }).toBe(liveA)
    // The events piled on the Log floor are in the open gates only.
    await expect.poll(() => treeCount(page, 'Inner'), { timeout: 15_000 }).toBeLessThan(liveA)
    for (const n of ['LiveA', 'LiveB', 'LiveC']) {
      await page.getByTestId(`tree-${n}`).click()
      await expect(page.getByLabel('CD3 min')).toHaveAttribute('placeholder', /no minimum/)
      await expect(page.getByLabel('CD3 min')).toHaveValue('')
      await expect(page.getByLabel('CD4 min')).toHaveValue('')
    }
    await page.getByTestId('tree-Inner').click()
    await expect(page.getByLabel('CD3 min')).not.toHaveValue('')
    // Open sides look different: dashed on the frame with an outward chevron.
    await page.getByTestId('tree-LiveA').click()
    await expect(page.locator('g[data-open="ws"]').first()).toBeVisible()
    await expect(page.getByTestId('open-side').first()).toBeVisible()
    await page.screenshot({ path: `${SHOTS}open_sides.png` })
  })

  test('a polygon taken to the axis limit runs on beyond it and keeps the piled events', async ({
    page,
  }) => {
    await single(page)
    await setAxes(page, 'CD3', 'CD4')
    await expect(plot(page).getByLabel(/^X axis scale: Log/)).toBeVisible()
    await page.getByTestId('tool-polygon').click()
    const box = await page.getByTestId('gate-hitarea').boundingBox()
    if (!box) throw new Error('no plot')
    for (const p of [
      // outside the plot frame: the stretch runs on beyond the axis (a vertex merely near an axis does not)
      { x: box.x - 4, y: box.y + box.height + 4 },
      { x: box.x + box.width * 0.62, y: box.y + box.height + 4 },
      { x: box.x + box.width * 0.62, y: box.y + box.height * 0.38 },
      { x: box.x - 4, y: box.y + box.height * 0.38 },
    ])
      await page.mouse.click(p.x, p.y)
    await page.keyboard.press('Enter')
    await page.getByLabel('Gate name').fill('PolyLive')
    await page.keyboard.press('Enter')
    await drawFrom(
      page,
      await fromCorner(page, -12, -12),
      { x: box.x + box.width * 0.62, y: box.y + box.height * 0.38 },
      'RectLive',
    )
    await expect.poll(() => treeCount(page, 'RectLive'), { timeout: 15_000 }).toBeGreaterThan(0)
    const r = await treeCount(page, 'RectLive')
    // Same region (edges on the same pixels), so the same events up to ties on the outline.
    await expect
      .poll(async () => Math.abs((await treeCount(page, 'PolyLive')) - r), { timeout: 15_000 })
      .toBeLessThanOrEqual(Math.max(3, r * 0.001))
    await page.getByTestId('tree-PolyLive').click()
    await expect(page.getByTestId('poly-open-note')).toBeVisible()
    await page.screenshot({ path: `${SHOTS}poly_open.png` })
  })

  test('geometry fields: Tab then type replaces the value; bad values are refused inline (F1)', async ({
    page,
  }) => {
    await single(page)
    await drawFrom(page, await at(page, 0.27, 0.1), await at(page, 0.52, 0.26), 'Lymph')
    await page.getByTestId('tree-Lymph').click()
    const max = page.getByLabel('FSC-A max')
    const before = await max.inputValue()
    expect(before).toMatch(/\d,\d{3}/)
    await page.getByLabel('FSC-A min').click()
    await page.keyboard.press('Tab')
    await expect(max).toBeFocused()
    // The whole plain number is selected, so typing replaces it.
    expect(
      await max.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([0, (await max.inputValue()).length])
    await page.keyboard.type('120000')
    await page.keyboard.press('Enter')
    await expect(max).toHaveValue('120,000')
    // fill() too
    await max.fill('125,000')
    await page.keyboard.press('Enter')
    await expect(max).toHaveValue('125,000')
    // Out of range or not a number: an inline error, the gate keeps its value.
    await max.fill('2.215e+11')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toContainText(
      'Outside the accepted range (-131,100 to 393,200',
    )
    await expect(max).toHaveAttribute('aria-invalid', 'true')
    await page.keyboard.press('Escape')
    await expect(max).toHaveValue('125,000')
    await max.fill('125,000200000')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toContainText('Not a number')
    await page.keyboard.press('Escape')
    await expect(max).toHaveValue('125,000')
    // min above max is refused too
    const min = page.getByLabel('FSC-A min')
    const minBefore = await min.inputValue()
    await min.fill('130000')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toContainText('Must be below the maximum (125,000)')
    await page.keyboard.press('Escape')
    await expect(min).toHaveValue(minBefore)
    expect(await treeCount(page, 'Lymph')).toBeGreaterThan(1000)
  })

  test('a gate edited for one sample has a badge in the tree', async ({ page }) => {
    await single(page)
    await drawFrom(page, await at(page, 0.27, 0.1), await at(page, 0.52, 0.26), 'Lymph')
    await page.getByTestId('tree-Lymph').click()
    await expect(page.getByTestId('tailored-badge')).toHaveCount(0)
    await page.getByLabel('Edit for this sample only').check()
    await page.getByLabel('FSC-A max').fill('130000')
    await page.keyboard.press('Enter')
    const badge = page.getByTestId('tree-Lymph').getByTestId('tailored-badge')
    await expect(badge).toBeVisible()
    await expect(badge).toHaveAttribute('data-tip', /Edited for this sample/)
  })
  test('after Enter in an Inspector number field, shortcuts act instead of typing into it', async ({
    page,
  }) => {
    await single(page)
    await drawFrom(page, await at(page, 0.27, 0.1), await at(page, 0.52, 0.26), 'Lymph')
    await page.getByTestId('tree-Lymph').click()
    const max = page.getByLabel('FSC-A max')
    await max.fill('130000')
    await page.keyboard.press('Enter')
    await expect(max).not.toBeFocused()
    await expect(max).toHaveValue('130,000')
    await page.keyboard.press('x')
    await expect(page.getByRole('dialog', { name: 'Choose parameter' })).toBeVisible()
    await expect(max).toHaveValue('130,000')
  })
})
