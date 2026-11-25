import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

// Round 2 of #63: gate edges on fluorescence channels, the axis range popup, windows, quadrant tilt handles.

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

async function setAxes(page: Page, x: string, y: string) {
  for (const [key, name] of [
    ['x', x],
    ['y', y],
  ] as const) {
    await page.keyboard.press(key)
    await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill(name)
    await page.keyboard.press('Enter')
  }
}

test('a vertex dragged to the corner of a fitted fluorescence plot reaches the corner', async ({
  page,
}) => {
  test.setTimeout(120_000)
  // a real compensated file: on a linear scale the fitted frame runs below 0, the scale's own start
  const file = fileURLToPath(
    new URL('../../../fixtures/fcs/small/test_comp_example.fcs', import.meta.url),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(file)
  await expect(page.getByText('test_comp_example').first()).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('2')
  await page.getByRole('button', { name: '1 plot' }).click()
  await expect(page.locator('.fs-g-plot').first()).toBeVisible()
  await setAxes(page, 'PE-A', 'Qdot605-A')
  for (const axis of ['X', 'Y']) {
    await page
      .getByRole('button', { name: new RegExp(`^${axis} axis scale`) })
      .first()
      .click()
    await page
      .getByRole('dialog', { name: 'Axis scale' })
      .getByRole('combobox')
      .selectOption('linear')
    await expect(page.getByLabel(new RegExp(`^${axis} axis scale: Lin`)).first()).toBeVisible()
    await page.waitForTimeout(500)
    await page.keyboard.press('Escape')
  }
  await page.waitForTimeout(1500)
  await page.getByTestId('tool-polygon').click()
  for (const [fx, fy] of [
    [0.3, 0.7],
    [0.6, 0.7],
    [0.6, 0.3],
    [0.3, 0.3],
  ] as const) {
    const p = await frac(page, fx, fy)
    await page.mouse.click(p.x, p.y)
  }
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.getByTestId('tree-Gate 1').click()
  const area = await page.getByTestId('gate-hitarea').first().boundingBox()
  if (!area) throw new Error('no plot')
  // the lower-left vertex, pulled well past the corner of the frame
  const from = await frac(page, 0.3, 0.3)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(area.x - 60, area.y + area.height + 60, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(500)
  const handles = await page
    .locator('circle.fs-g-handle')
    .evaluateAll((els) =>
      els.map((e) => [
        e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2,
        e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2,
      ]),
    )
  const corner = handles.find(
    (h) => Math.abs(h[0] - area.x) < 3 && Math.abs(h[1] - (area.y + area.height)) < 3,
  )
  expect(corner, JSON.stringify({ handles, area })).toBeTruthy()
})

test('the axis range popup holds its Min and Max boxes', async ({ page }) => {
  test.setTimeout(90_000)
  await open(page)
  await page
    .getByLabel(/^X axis scale/)
    .first()
    .click()
  const pop = page.locator('.fs-g-pop').first()
  const pb = await pop.boundingBox()
  if (!pb) throw new Error('no popup')
  for (const id of ['axis-range-min', 'axis-range-max', 'axis-range-apply', 'axis-range-auto']) {
    const bb = await page.getByTestId(id).boundingBox()
    if (!bb) throw new Error(id)
    expect(bb.x).toBeGreaterThanOrEqual(pb.x)
    expect(bb.x + bb.width).toBeLessThanOrEqual(pb.x + pb.width + 0.5)
  }
  // the two boxes sit side by side and do not overlap
  const lo = await page.getByTestId('axis-range-min').boundingBox()
  const hi = await page.getByTestId('axis-range-max').boundingBox()
  if (!lo || !hi) throw new Error('boxes')
  expect(lo.x + lo.width).toBeLessThanOrEqual(hi.x)
})

test('a quadrant line turns by dragging the handle where it meets the plot edge', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await open(page)
  await page.getByTestId('tool-quadrant').click()
  const c = await frac(page, 0.5, 0.5)
  await page.mouse.click(c.x, c.y)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const q = page.locator('[data-testid^="tree-"]:not([data-testid="tree-All events"])')
  await expect(q).toHaveCount(4)
  await q.first().click()
  const total = async () => {
    let n = 0
    for (let i = 0; i < 4; i++)
      n += Number((await q.nth(i).locator('.fs-g-rowcount').innerText()).replace(/[^0-9]/g, ''))
    return n
  }
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
  // drag the right end of the horizontal line up
  const end = page.getByTestId('quad-tilt-handle-hr').locator('circle')
  const eb = await end.boundingBox()
  if (!eb) throw new Error('no handle')
  const area = await page.getByTestId('gate-hitarea').first().boundingBox()
  if (!area) throw new Error('no plot')
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width, area.y + area.height * 0.25, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(1000)
  await expect(q).toHaveCount(4)
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
  await expect(page.getByTestId('quad-tilt-h')).not.toHaveValue('0')
  const tilt = Number(await page.getByTestId('quad-tilt-h').inputValue())
  expect(tilt).toBeGreaterThan(5)
  // the top of the vertical line, dragged to the right, leans it
  const top = page.getByTestId('quad-tilt-handle-vt').locator('circle')
  const tb = await top.boundingBox()
  if (!tb) throw new Error('no top handle')
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.8, area.y, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(1000)
  expect(Number(await page.getByTestId('quad-tilt-v').inputValue())).toBeGreaterThan(5)
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
  // dragging a handle back to the middle straightens the line
  await page.getByRole('button', { name: 'Straighten' }).click()
  await expect(page.getByTestId('quad-tilt-h')).toHaveValue('0')
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
})

test('quadrant lines tilt by dragging when the two axes have very different scales', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const file = fileURLToPath(
    new URL('../../../fixtures/fcs/small/test_comp_example.fcs', import.meta.url),
  )
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.locator('input[type=file]').first().setInputFiles(file)
  await expect(page.getByText('test_comp_example').first()).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('2')
  await page.getByRole('button', { name: '1 plot' }).click()
  await expect(page.locator('.fs-g-plot').first()).toBeVisible()
  await setAxes(page, 'FSC-A', 'PE-A')
  await page.waitForTimeout(1500)
  await page.getByTestId('tool-quadrant').click()
  const c = await frac(page, 0.5, 0.5)
  await page.mouse.click(c.x, c.y)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const q = page.locator('[data-testid^="tree-"]:not([data-testid="tree-All events"])')
  await expect(q).toHaveCount(4)
  await q.first().click()
  const area = await page.getByTestId('gate-hitarea').first().boundingBox()
  if (!area) throw new Error('no plot')
  const end = page.getByTestId('quad-tilt-handle-hr').locator('circle')
  const eb = await end.boundingBox()
  if (!eb) throw new Error('no handle')
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2)
  await page.mouse.down()
  // a quarter of the way up the right edge: a clear tilt, well short of the limit
  await page.mouse.move(area.x + area.width, area.y + area.height * 0.25, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(800)
  const tilt = Number(await page.getByTestId('quad-tilt-h').inputValue())
  expect(tilt).toBeGreaterThan(10)
  expect(tilt).toBeLessThan(60)
  // and the handle followed the pointer to where it was let go
  const after = await page.getByTestId('quad-tilt-handle-hr').locator('circle').boundingBox()
  if (!after) throw new Error('no handle after')
  expect(Math.abs(after.y + after.height / 2 - (area.y + area.height * 0.25))).toBeLessThan(6)
})
