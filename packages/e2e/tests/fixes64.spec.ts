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

test('a quadrant arm turns on its own by dragging the handle where it meets the plot edge', async ({
  page,
}) => {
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
  // drag the right arm up: the left arm stays where it is (four arms, not two lines)
  const left = page.getByTestId('quad-tilt-handle-hl').locator('circle')
  const lb0 = await left.boundingBox()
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
  await expect(page.getByTestId('quad-tilt-hl')).toHaveValue('0')
  const lb1 = await left.boundingBox()
  if (!lb0 || !lb1) throw new Error('no left handle')
  expect(Math.abs(lb1.y - lb0.y)).toBeLessThan(2)
  // the top arm, dragged to the right, leans; the bottom arm does not
  const top = page.getByTestId('quad-tilt-handle-vt').locator('circle')
  const tb = await top.boundingBox()
  if (!tb) throw new Error('no top handle')
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.8, area.y, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(1000)
  expect(Number(await page.getByTestId('quad-tilt-v').inputValue())).toBeGreaterThan(5)
  await expect(page.getByTestId('quad-tilt-vb')).toHaveValue('0')
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
  // Shift+drag turns the whole line: the bottom arm takes the top arm along
  const bottom = page.getByTestId('quad-tilt-handle-vb').locator('circle')
  const bb = await bottom.boundingBox()
  if (!bb) throw new Error('no bottom handle')
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2)
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(area.x + area.width * 0.35, area.y + area.height, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await page.waitForTimeout(1000)
  const vb = Number(await page.getByTestId('quad-tilt-vb').inputValue())
  expect(vb).toBeGreaterThan(5)
  await expect(page.getByTestId('quad-tilt-v')).toHaveValue(String(vb))
  await expect.poll(total, { timeout: 15_000 }).toBe(50_000)
  // Straighten sets every arm back to 0
  await page.getByRole('button', { name: 'Straighten' }).click()
  for (const id of ['h', 'hl', 'v', 'vb'])
    await expect(page.getByTestId(`quad-tilt-${id}`)).toHaveValue('0')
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
  const q = page.locator('[role="treeitem"][aria-level="2"]')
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

// Round 15: drawn gates reaching the frame, keyboard gates, scale pop-up, overlays across groups.
const SHOTS = '../../demo/beta/fix15/gate15'

test.describe('round 15 gating', () => {
  test('a rectangle let go just inside the top-right corner reaches the axis limit; naming it is one undo step', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await open(page)
    const b = await page.getByTestId('gate-hitarea').first().boundingBox()
    if (!b) throw new Error('no plot')
    await page.getByTestId('tool-rect').click()
    const p = await frac(page, 0.3, 0.7)
    await page.mouse.move(p.x, p.y)
    await page.mouse.down()
    // 2 px inside the top-right corner: the natural "cover the plot" drag
    await page.mouse.move(b.x + b.width - 2, b.y + 2, { steps: 8 })
    await page.mouse.up()
    await page.getByLabel('Gate name').fill('Whole')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Whole')).toBeVisible()
    await expect(page.getByLabel('FSC-A max')).toHaveValue('262,144')
    await expect(page.getByLabel('SSC-A max')).toHaveValue('262,144')
    const note = page.getByTestId('gate-at-axis-note')
    await expect(note).toContainText(/this sample has no events beyond it|beyond the axis here and/)
    // the gate is shared by the group: the choice stays even when this sample has nothing beyond
    await expect(page.getByTestId('gate-open-at-axis')).toBeVisible()
    // the plot's text alternative names the sample, the population and the gate with its count
    const desc = page.getByTestId('plot-description').first()
    await expect(desc).toContainText('demo_pbmc, All events')
    await expect(desc).toContainText(/Gates shown: Whole [\d,]+ \(/)
    await page.screenshot({ path: `${SHOTS}/01-corner-rect.png` })
    // one gesture, one step: a single undo removes the named gate (no "Gate 1" left behind)
    await page.getByTestId('gate-hitarea').first().focus()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.getByTestId('toast')).toContainText('Undid: New gate')
    await expect(page.getByTestId('tree-Whole')).toHaveCount(0)
    await expect(page.getByTestId('tree-Gate 1')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(page.getByTestId('tree-Whole')).toBeVisible()
  })

  test('Enter makes a polygon, a quadrant and a magnetic gate from the keyboard', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await open(page)
    const items = page.getByRole('treeitem')
    const n0 = await items.count()
    const plot = page.getByTestId('gate-hitarea').first()
    for (const [key, added] of [
      ['p', 1],
      ['q', 4],
      ['m', 1],
    ] as const) {
      await plot.focus()
      await page.keyboard.press(key)
      await plot.focus()
      const before = await items.count()
      await page.keyboard.press('Enter')
      await expect(page.getByLabel('Gate name')).toBeVisible()
      if (key === 'q') await page.screenshot({ path: `${SHOTS}/02-quad-namebox.png` })
      // Esc keeps the default name, and says so
      await page.keyboard.press(key === 'm' ? 'Escape' : 'Enter')
      if (key === 'm') await expect(page.getByTestId('toast')).toContainText('Kept the name')
      await expect(items).toHaveCount(before + added)
    }
    expect(await items.count()).toBe(n0 + 6)
    // the polygon: a square over the central half of the view
    await page.getByTestId('tree-Gate 1').click()
    await expect(page.getByText('4 vertices')).toBeVisible()
  })

  test('Enter puts a quadrant between the populations and a magnetic gate round a population', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await open(page)
    await setAxes(page, 'CD3', 'CD4')
    await page.waitForTimeout(1500)
    const plot = page.getByTestId('gate-hitarea').first()
    await plot.focus()
    await page.keyboard.press('q')
    await plot.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.getByRole('treeitem').filter({ hasText: 'CD3' }).first().click()
    // CD4: between the CD4− band near 0 and the CD4+ cloud near 10^3.5, not the median (about 19)
    const cd4 = Number(
      (await page.getByLabel(/^Quadrant centre CD4/).inputValue()).replace(/,/g, ''),
    )
    expect(cd4).toBeGreaterThan(40)
    expect(cd4).toBeLessThan(1500)
    await plot.focus()
    await page.keyboard.press('m')
    await plot.focus()
    await page.keyboard.press('Enter')
    const box = page.getByLabel('Gate name')
    await expect(box).toBeVisible()
    await page.screenshot({ path: '../../demo/beta/fix17/labels17/keyboard-magnetic.png' })
    // a usable size, not a sliver, and the name box clear of it
    const gate = await page.locator('polygon.fs-g-gate').last().boundingBox()
    const frame = await plot.boundingBox()
    const nb = await box.boundingBox()
    if (!gate || !frame || !nb) throw new Error('no gate')
    // (round the dense CD3− CD4− cluster: compact on this scale, but no thin band)
    expect(gate.width).toBeGreaterThanOrEqual(frame.width / 20)
    expect(gate.height).toBeGreaterThanOrEqual(frame.height / 20)
    expect(Math.min(gate.width, gate.height) / Math.max(gate.width, gate.height)).toBeGreaterThan(
      0.4,
    )
    expect(
      nb.y + nb.height <= gate.y + 1 ||
        nb.y >= gate.y + gate.height - 1 ||
        nb.x + nb.width <= gate.x + 1 ||
        nb.x >= gate.x + gate.width - 1,
      'the name box is clear of the gate',
    ).toBe(true)
    await page.keyboard.press('Enter')
  })

  test('Polygon in New gate from coordinates takes a vertex list', async ({ page }) => {
    test.setTimeout(120_000)
    await open(page)
    await page.getByTestId('gate-hitarea').first().focus()
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('New gate from coordinates')
    await page.keyboard.press('Enter')
    await page.getByTestId('newgate-kind').selectOption('polygon')
    await page.getByTestId('newgate-vertices').fill('20000, 20000\n120000, 20000\n70000, 150000')
    await page.getByTestId('newgate-create').click()
    await expect(page.getByText('3 vertices')).toBeVisible()
  })

  test('a typed vertex out of range is refused; one beyond the axis says so', async ({ page }) => {
    test.setTimeout(120_000)
    await open(page)
    const plot = page.getByTestId('gate-hitarea').first()
    await plot.focus()
    await page.keyboard.press('p')
    await plot.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.getByText('4 vertices').click()
    const v = page.getByLabel('Vertex 1 X')
    await v.fill('-9e9')
    await v.press('Enter')
    await expect(v).toHaveAttribute('aria-invalid', 'true')
    await expect(
      page.getByRole('alert').filter({ hasText: 'Outside the accepted range' }),
    ).toBeVisible()
    await page.screenshot({ path: `${SHOTS}/03-vertex-refused.png` })
    await v.fill('-200')
    await v.press('Enter')
    await expect(v).not.toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByTestId('field-beyond-axis').first()).toContainText('Beyond the axis')
    await page.screenshot({ path: `${SHOTS}/04-vertex-beyond.png` })
  })

  test('a scale chosen in the axis pop-up applies even when Esc follows at once', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await open(page)
    const fig = page
      .locator('figure')
      .filter({ has: page.getByTestId('gate-hitarea') })
      .first()
    await expect(fig.getByLabel(/^X axis scale: Lin/)).toBeVisible()
    await page.getByTestId('axis-x-transform').first().click()
    await page
      .getByRole('dialog', { name: 'Axis scale' })
      .getByLabel('Scale')
      .selectOption('logicle')
    await page.keyboard.press('Escape')
    await expect(fig.getByLabel(/^X axis scale: Logicle/)).toBeVisible()
    // the axis button's tooltip follows the parameter
    await setAxes(page, 'CD3', 'CD4')
    await expect(page.getByTestId('axis-y').first()).toHaveAttribute('data-tip', /CD4/)
  })

  test('the overlay offers the same population in samples of other groups', async ({ page }) => {
    test.setTimeout(150_000)
    await open(page, ['s1.fcs', 's2.fcs'])
    await rect(page, [0.25, 0.85], [0.6, 0.45], 'Cells')
    await page.getByRole('button', { name: 'Workspace', exact: true }).click()
    await page.getByRole('button', { name: 'New group', exact: true }).click()
    await page.getByLabel('New group name').fill('Stim')
    await page.keyboard.press('Enter')
    await page.getByRole('option', { name: /^All groups/ }).click()
    await page.getByRole('row', { name: /^Select s2/ }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move to Stim' }).click()
    await page
      .getByTestId('move-dialog')
      .getByRole('button', { name: /^Copy 1 gate/ })
      .click()
    await page.getByRole('row', { name: /^Select s1/ }).click()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await page.getByTestId('tree-Cells').click()
    await page.getByRole('button', { name: 'Histogram' }).click()
    await page.getByTestId('overlay-open').click()
    const item = page.getByTestId('overlay-sample-s2')
    await expect(page.getByText('Stim (same population)')).toBeVisible()
    await expect(item).toBeEnabled()
    await page.screenshot({ path: `${SHOTS}/05-overlay-groups.png` })
    await item.click()
    await expect(page.getByTestId('overlay-plot')).toContainText('s2', { timeout: 30_000 })
  })

  test('a gate with no events shows no medians; resizing mid-drag cancels the drag', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await open(page)
    await rect(page, [0.01, 0.01], [0.04, 0.04], 'Empty')
    await page.getByTestId('tree-Empty').click()
    await expect(page.getByTestId('tree-Empty')).not.toContainText('computing')
    if ((await count(page, 'Empty')) === 0) {
      await expect(page.getByTestId('stat-count')).toHaveText('0')
      await expect(page.getByTestId('stat-param').first()).toContainText('–')
      await expect(page.getByTestId('stat-param').nth(1)).toContainText('SSC-A: median –')
      await expect(page.getByTestId('stat-param').first()).toContainText('FSC-A: median –')
    }
    await rect(page, [0.3, 0.7], [0.5, 0.4], 'Lymph')
    // the tree's count, once computed
    await expect.poll(() => count(page, 'Lymph')).toBeGreaterThan(0)
    // under load the first count shown can still be refined: take it once it holds steady
    let n = await count(page, 'Lymph')
    await expect
      .poll(async () => {
        await page.waitForTimeout(400)
        const now = await count(page, 'Lymph')
        const same = now === n
        n = now
        return same
      })
      .toBe(true)
    await page.getByTestId('tree-Lymph').click()
    const c = await frac(page, 0.4, 0.55)
    await page.mouse.move(c.x, c.y)
    await page.mouse.down()
    await page.mouse.move(c.x + 40, c.y + 30, { steps: 4 })
    await page.setViewportSize({ width: 1024, height: 600 })
    await page.mouse.move(c.x + 60, c.y + 50, { steps: 4 })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.mouse.up()
    await expect(page.getByTestId('toast')).toContainText('gesture was cancelled')
    await expect.poll(() => count(page, 'Lymph')).toBe(n)
  })
})
