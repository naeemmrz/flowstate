import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

// Issue #63: Fit covers every event, typed axis limits, gate edges, raised signs, backgating,
// tilted quadrants.

async function open(page: Page, names: string[] = ['demo_pbmc.fcs']) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const buffer = readFileSync(DEMO)
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles(names.map((name) => ({ name, mimeType: 'application/octet-stream', buffer })))
  await expect(page.getByText(names[0]?.replace('.fcs', '') ?? '').first()).toBeVisible({
    timeout: 30_000,
  })
  await page.keyboard.press('2')
  await page.getByRole('button', { name: '1 plot' }).click()
  await expect(page.locator('.fs-g-plot').first()).toBeVisible()
  await page.waitForTimeout(1500)
}

const frac = async (page: Page, fx: number, fy: number) => {
  const b = await page.getByTestId('gate-hitarea').first().boundingBox()
  if (!b) throw new Error('no plot')
  return { x: b.x + fx * b.width, y: b.y + fy * b.height }
}

async function rect(page: Page, a: [number, number], b: [number, number], name: string) {
  await page.getByTestId('tool-rect').click()
  const p = await frac(page, ...a)
  const q = await frac(page, ...b)
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(q.x, q.y, { steps: 6 })
  await page.mouse.up()
  await page.getByLabel('Gate name').fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId(`tree-${name}`)).toBeVisible()
}

const count = async (page: Page, name: string) =>
  Number(
    (await page.getByTestId(`tree-${name}`).locator('.fs-g-rowcount').innerText()).replace(
      /[^0-9]/g,
      '',
    ),
  )

test('Fit puts every event on the plot (pressed again when far outliers were left off)', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await open(page)
  // the first Fit leaves the few far outliers off and says so; the second shows every event
  await page.getByRole('button', { name: 'Fit' }).click()
  await expect(page.getByText(/Fit \(F\) again shows every event/)).toBeVisible()
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Fit' }).click()
  await expect(page.getByText('Every event is on the plot, far outliers included')).toBeVisible()
  await page.waitForTimeout(800)
  // a gate from corner to corner of the fitted plot holds all events
  await rect(page, [0.004, 0.996], [0.996, 0.004], 'Everything')
  await expect.poll(() => count(page, 'Everything'), { timeout: 15_000 }).toBe(50_000)
})

test('axis limits can be typed in data units', async ({ page }) => {
  test.setTimeout(90_000)
  await open(page)
  await page
    .getByLabel(/^X axis scale/)
    .first()
    .click()
  await page.getByTestId('axis-range-min').fill('0')
  await page.getByTestId('axis-range-max').fill('100K')
  await page.getByTestId('axis-range-apply').click()
  await page.waitForTimeout(600)
  // reopened, the window shows what was typed
  await page.keyboard.press('Escape')
  await page
    .getByLabel(/^X axis scale/)
    .first()
    .click()
  await expect(page.getByTestId('axis-range-max')).toHaveValue('100,000')
  await expect(page.getByTestId('axis-range-min')).toHaveValue('0')
  // a window the wrong way round is refused with the reason
  await page.getByTestId('axis-range-min').fill('200K')
  await page.getByTestId('axis-range-apply').click()
  await expect(page.getByTestId('axis-range-problem')).toContainText('minimum must be below')
  // Auto goes back
  await page.getByTestId('axis-range-auto').click()
})

test('drawing a gate never meets an invisible wall and shows no edge zones by default', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await open(page)
  await page.getByTestId('tool-rect').click()
  const a = await frac(page, 0.5, 0.5)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  // dragged well past the corner of the frame: the pointer is free to go there
  const b = await frac(page, -0.06, 1.06)
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await expect(page.getByTestId('open-snap-zone')).toHaveCount(0)
  await page.mouse.up()
  await page.getByLabel('Gate name').fill('Corner')
  await page.keyboard.press('Enter')
  await page.getByTestId('tree-Corner').click()
  // the corner of the plot is reachable: the gate runs right to the left and bottom of the axes
  await expect(page.getByTestId('gate-at-axis-note')).toBeVisible()
})

test('plus and minus signs in population names are raised', async ({ page }) => {
  test.setTimeout(90_000)
  await open(page)
  await rect(page, [0.3, 0.7], [0.6, 0.3], 'CD3+ CD4-')
  await expect(page.getByTestId('tree-CD3+ CD4-').locator('sup.fs-g-sign')).toHaveCount(2)
  // the plain name is still the name
  await expect(page.getByTestId('tree-CD3+ CD4-')).toContainText('CD3+ CD4−')
})

test('backgating draws a nested population on its parents’ plots', async ({ page }) => {
  test.setTimeout(120_000)
  await open(page)
  await rect(page, [0.2, 0.8], [0.8, 0.2], 'Parent')
  await page.getByTestId('tree-Parent').dblclick()
  await page.waitForTimeout(1500)
  await rect(page, [0.4, 0.6], [0.6, 0.4], 'Child')
  await page.getByTestId('tree-Child').click()
  await page.getByTestId('backgate-toggle').click()
  await expect(page.getByTestId('backgate-toggle')).toHaveAttribute('aria-pressed', 'true')
  // on the parent's plot the child's events are drawn over it
  await page.getByTestId('tree-Parent').click()
  await expect(page.getByTestId('backgate-note')).toContainText('Child')
  await expect
    .poll(async () =>
      Number(await page.getByTestId('backgate-canvas').first().getAttribute('data-points')),
    )
    .toBeGreaterThan(50)
  // off again: nothing drawn
  await page.getByTestId('backgate-toggle').click()
  await expect(page.getByTestId('backgate-note')).toHaveCount(0)
})

test('the lines of a quadrant can be tilted, and straightened again', async ({ page }) => {
  test.setTimeout(90_000)
  await open(page)
  await page.getByTestId('tool-quadrant').click()
  const c = await frac(page, 0.5, 0.5)
  await page.mouse.click(c.x, c.y)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const q = page.locator('[role="treeitem"][aria-level="2"]')
  await expect(q).toHaveCount(4)
  await q.first().click()
  const total = async () => {
    let n = 0
    for (let i = 0; i < 4; i++)
      n += Number((await q.nth(i).locator('.fs-g-rowcount').innerText()).replace(/[^0-9]/g, ''))
    return n
  }
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
  await page.getByTestId('quad-tilt-h').fill('12')
  await page.getByTestId('quad-tilt-v').fill('-8')
  await page.waitForTimeout(1200)
  // still four gates, every event in exactly one of them
  await expect(q).toHaveCount(4)
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
  await expect(page.getByTestId('quad-tilt-h')).toHaveValue('12')
  await page.getByRole('button', { name: 'Straighten' }).click()
  await expect(page.getByTestId('quad-note')).toBeVisible()
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
})
