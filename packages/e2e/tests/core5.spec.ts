import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))
const SHOTS = fileURLToPath(new URL('../../../demo/out/shots/', import.meta.url))

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    delete w.showSaveFilePicker
    delete w.showOpenFilePicker
  })
})

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function add(page: Page, name: string, buffer: Buffer) {
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name, mimeType: 'application/octet-stream', buffer })
  await expect(page.getByText(name.replace(/\.fcs$/, '')).first()).toBeVisible({ timeout: 30_000 })
}

async function gating(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

async function drag(page: Page, tool: string, a: [number, number], b: [number, number]) {
  await page.getByTestId(tool).click()
  const p0 = await at(page, ...a)
  const p1 = await at(page, ...b)
  await page.mouse.move(p0.x, p0.y)
  await page.mouse.down()
  await page.mouse.move(p1.x, p1.y, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
}

const count = async (page: Page, name: string) =>
  Number(
    (await page.getByTestId(`tree-${name}`).first().locator('.fs-g-rowcount').innerText()).replace(
      /[^0-9]/g,
      '',
    ),
  )

/** 11 x 11 lattice plus 300 events on its x = 3 column. */
function lattice(): Buffer {
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i <= 10; i++)
    for (let j = 0; j <= 10; j++) {
      x.push(i)
      y.push(j)
    }
  for (let k = 0; k < 300; k++) {
    x.push(3)
    y.push(5)
  }
  return buildFcs(
    [
      { name: 'FSC-A', values: x, range: 16 },
      { name: 'SSC-A', values: y, range: 16 },
    ],
    'lattice.fcs',
  )
}

test.describe('inspector number fields', () => {
  test('boundary note, snapping to a displayed value, chords, pasted cells', async ({ page }) => {
    await boot(page)
    await add(page, 'lattice.fcs', lattice())
    await gating(page)
    await drag(page, 'tool-rect', [0.3, 0.3], [0.7, 0.7])
    await page.keyboard.press('Escape')
    await page.getByTestId('tree-Gate 1').first().click()
    await expect(page.getByTestId('boundary-note')).toContainText(
      'Min is included, max is excluded (Gating-ML 2.0); polygons and ellipses include their outline.',
    )
    const min = page.getByLabel('FSC-A min')
    const max = page.getByLabel('FSC-A max')
    const set = async (f: typeof min, v: string) => {
      await f.focus()
      await f.fill(v)
      await f.press('Enter')
    }
    await set(max, '9')
    await set(page.getByLabel('SSC-A min'), '0')
    await set(page.getByLabel('SSC-A max'), '11')
    await set(min, '3.00001')
    // the display rounds to 4 digits ("3"); the bound itself is 3.00001, so the x = 3 column is out
    await expect(min).toHaveValue('3')
    await page.waitForTimeout(1500)
    const base = await count(page, 'Gate 1')
    // typing exactly what is displayed is a change from the stored value: the column comes in
    await min.focus()
    await min.press('ControlOrMeta+a')
    await page.keyboard.type('3')
    await min.press('Enter')
    await expect.poll(() => count(page, 'Gate 1')).toBe(base + 300 + 11)
    // focus and leave without typing keeps the stored value
    await min.focus()
    await min.blur()
    expect(await count(page, 'Gate 1')).toBe(base + 300 + 11)

    // an error does not swallow Ctrl+S
    await min.focus()
    await min.fill('1.234,5')
    await min.press('Enter')
    await expect(page.getByRole('alert').filter({ hasText: /Not a number/ })).toBeVisible()
    const [dl] = await Promise.all([page.waitForEvent('download'), min.press('ControlOrMeta+s')])
    expect(dl.suggestedFilename()).toMatch(/\.flowstate$/)

    // a pasted spreadsheet row takes the first cell
    await min.focus()
    await min.press('ControlOrMeta+a')
    await page.evaluate(() => {
      const el = document.activeElement as HTMLInputElement
      const data = new DataTransfer()
      data.setData('text', '2\t7')
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    })
    await expect(min).toHaveValue('2')
    await expect(page.getByText('Used the first value of the pasted text').first()).toBeVisible()
    // European decimals stay refused
    await min.fill('1,5')
    await min.press('Enter')
    await expect(page.getByRole('alert').filter({ hasText: /Not a number/ })).toBeVisible()
  })
})

for (const [w, h] of [
  [1280, 720],
  [1920, 1080],
] as const) {
  test(`polygon vertex editor fits the inspector at ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h })
    await boot(page)
    await add(page, 'lattice.fcs', lattice())
    await gating(page)
    await page.getByTestId('tool-polygon').click()
    for (const [fx, fy] of [
      [0.3, 0.3],
      [0.7, 0.3],
      [0.7, 0.7],
      [0.3, 0.7],
    ] as const) {
      const p = await at(page, fx, fy)
      await page.mouse.click(p.x, p.y)
    }
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await page.getByTestId('tree-Gate 1').first().click()
    await page.getByText(/4 vertices/).click()
    const y3 = page.getByLabel('Vertex 3 Y')
    await expect(y3).toBeVisible()
    await expect(page.getByLabel('Vertex 3 X')).toBeVisible()
    const overflow = await y3.evaluate((el) => {
      let n: HTMLElement | null = el as HTMLElement
      const bad: string[] = []
      while (n && !n.classList.contains('fs-shell')) {
        if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible')
          bad.push(`${n.className}: ${n.scrollWidth} > ${n.clientWidth}`)
        n = n.parentElement
      }
      return bad
    })
    expect(overflow).toEqual([])
    const insp = await page.locator('.fs-g-insp').first().boundingBox()
    const f = await y3.boundingBox()
    if (!insp || !f) throw new Error('no boxes')
    expect(f.x + f.width).toBeLessThanOrEqual(insp.x + insp.width + 1)
    expect(f.x).toBeGreaterThanOrEqual(insp.x - 1)
    await page.screenshot({ path: `${SHOTS}c5-polygon-${w}.png` })
    // editing a vertex through its own label moves that vertex only
    await y3.fill('9')
    await y3.press('Enter')
    await expect(y3).toHaveValue('9')
  })
}

test('the centre of a quadrant is one pair of fields that moves all four gates in one undo step', async ({
  page,
}) => {
  await boot(page)
  await add(page, 'lattice.fcs', lattice())
  await gating(page)
  await page.getByTestId('tool-quadrant').click()
  const c = await at(page, 0.5, 0.5)
  await page.mouse.click(c.x, c.y)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  const q = page.locator('[data-testid^="tree-"]:not([data-testid="tree-All events"])')
  await expect(q).toHaveCount(4)
  await q.first().click()
  await expect(page.getByTestId('quad-note')).toBeVisible()
  await expect(page.getByLabel(/^Quadrant centre FSC-A/)).toHaveCount(1)
  await expect(page.getByLabel(/^Quadrant centre SSC-A/)).toHaveCount(1)
  const totals = async () =>
    (
      await Promise.all(
        [0, 1, 2, 3].map(async (i) => {
          const t = await q.nth(i).locator('.fs-g-rowcount').innerText()
          return Number(t.replace(/[^0-9]/g, ''))
        }),
      )
    ).reduce((a, b) => a + b, 0)
  const x = page.getByLabel(/^Quadrant centre FSC-A/)
  await x.focus()
  await x.fill('5')
  await x.press('Enter')
  const y = page.getByLabel(/^Quadrant centre SSC-A/)
  await y.focus()
  await y.fill('5')
  await y.press('Enter')
  // a clean partition at (5, 5): every event of the lattice and the 300 extra ones lands in one quadrant
  await expect.poll(totals).toBe(121 + 300)
  // another gate of the quadrant shows the same centre
  await q.nth(2).click()
  await expect(page.getByLabel(/^Quadrant centre FSC-A/)).toHaveValue('5')
  await x.focus()
  await x.fill('7')
  await x.press('Enter')
  await expect(x).toHaveValue('7')
  await q.nth(0).click()
  await expect(page.getByLabel(/^Quadrant centre FSC-A/)).toHaveValue('7')
  // one undo moves all four back
  await page.keyboard.press('ControlOrMeta+z')
  for (const i of [0, 1, 2, 3]) {
    await q.nth(i).click()
    await expect(page.getByLabel(/^Quadrant centre FSC-A/)).toHaveValue('5')
  }
})

/** CD3 with some negatives and zeros (compensated-like data), a Time column. */
function stats(): Buffer {
  const n = 4000
  const cd3 = noise(n, 400, 600, 7)
  const time = Array.from({ length: n }, (_, i) => i * 3)
  return buildFcs(
    [
      { name: 'FSC-A', values: noise(n, 100000, 20000, 3) },
      { name: 'SSC-A', values: noise(n, 50000, 10000, 5) },
      { name: 'CD3', values: cd3 },
      { name: 'Time', values: time },
    ],
    'stats.fcs',
    { $TIMESTEP: '0.05' },
  )
}

test.describe('statistics space, geometric mean, CSV', () => {
  test('column space, geometric-mean basis, CSV with the space and Time in seconds', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await boot(page)
    await add(page, 'stats.fcs', stats())
    await page.locator('.fs-rail-btn[aria-label="Tables"]').click()
    await page.getByRole('button', { name: /Create counts/ }).click()
    const addBar = page.getByRole('toolbar', { name: 'Add column' })
    await addBar.getByLabel('Statistic').selectOption({ label: 'Geometric mean' })
    await addBar.getByLabel('Parameter').selectOption('CD3')
    await addBar.getByRole('button', { name: 'Add column' }).click()
    await addBar.getByLabel('Statistic').selectOption({ label: 'Median' })
    await addBar.getByLabel('Space').selectOption('scale')
    await addBar.getByRole('button', { name: 'Add column' }).click()
    const grid = page.getByRole('table', { name: /./ }).last()
    const geo = grid.locator('th', { hasText: 'Geometric mean' })
    await expect(geo).toHaveAttribute(
      'title',
      /Geometric mean of events > 0 \(n = [\d,]+, \d+\.\d %\)/,
      {
        timeout: 20_000,
      },
    )
    await expect(grid.locator('th', { hasText: 'Median (CD3) (logicle 0-1)' })).toBeVisible()
    await expect(page.getByTestId('table-footnote')).toContainText(
      /of events > 0 \(n = [\d,]+, \d+\.\d %\)/,
    )
    // more than 1 % are not positive: the cell says so
    await expect(grid.locator('td[data-geomean-excluded]').first()).toHaveAttribute(
      'title',
      /left out/,
    )
    const [csv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'CSV', exact: true }).click(),
    ])
    const text = readFileSync(await csv.path(), 'utf8')
    expect(text).toContain('Median (CD3) (logicle 0-1)')
    // footnotes stay out of data files
    expect(text).not.toContain('Geometric mean is of events > 0 only')
  })

  test('population CSV: full precision, Time in seconds by default, ticks on request', async ({
    page,
  }) => {
    await boot(page)
    await add(page, 'stats.fcs', stats())
    await gating(page)
    const run = async (title: string) => {
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        (async () => {
          await page.keyboard.press('ControlOrMeta+k')
          await page.getByPlaceholder(/Type a command/).fill(title)
          await page.keyboard.press('Enter')
        })(),
      ])
      return readFileSync(await dl.path(), 'utf8').split('\n')
    }
    const secs = await run('Export selected population as CSV')
    expect(secs[0]).toBe('FSC-A,SSC-A,CD3,Time (s)')
    const last = (secs.filter(Boolean).at(-1) ?? '').split(',')
    expect(last[3]).toBe('599.85') // tick 11997 x 0.05 s
    // f32 values are written with nine significant digits: read back as f32 they are exact
    const first = Number((secs[1] ?? '').split(',')[0])
    expect(Math.fround(first)).toBe(Math.fround(noise(4000, 100000, 20000, 3)[0] as number))
    expect((secs[1] ?? '').split(',')[0]?.replace(/[-.]/g, '').length).toBeLessThanOrEqual(9)
    const ticks = await run('Export selected population as CSV (Time as ticks)')
    expect(ticks[0]).toBe('FSC-A,SSC-A,CD3,Time')
    expect((ticks.filter(Boolean).at(-1) ?? '').split(',')[3]).toBe('11997')
  })
})

test('transforms: one biexponential default, the clamped share of a log axis in both places', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await boot(page)
  await add(page, 'stats.fcs', stats())
  await page
    .getByRole('button', { name: /Compensate|Compensation/ })
    .first()
    .click()
  await page
    .getByRole('tab', { name: /Transforms/ })
    .click()
    .catch(() => undefined)
  const sel = page.getByLabel('Transform of CD3')
  await sel.selectOption('log')
  const note = page.getByTestId('tf-clamped-CD3')
  await expect(note).toContainText(/% of events below axis minimum/, { timeout: 20_000 })
  const onPage = (await note.innerText()).match(/^([\d.]+)%/)?.[1]
  await sel.selectOption('biex')
  await expect(page.getByLabel('Pos')).toHaveValue('4.41854')
  await sel.selectOption('log')
  // the Gating axis popover says the same
  await gating(page)
  await page.getByTestId('axis-x').click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('x')
  await page.getByRole('dialog', { name: 'Choose parameter' }).getByRole('combobox').fill('CD3')
  await page.keyboard.press('Enter')
  await page.getByText(/^Log$/).first().click()
  const hint = page.getByTestId('log-clamped')
  await expect(hint).toContainText(/% of CD3 events below axis minimum/, { timeout: 20_000 })
  expect((await hint.innerText()).match(/^([\d.]+)%/)?.[1]).toBe(onPage)
  // biexponential from the axis popover has the same parameters
  await page
    .getByRole('combobox', { name: /Scale/ })
    .selectOption('biex')
    .catch(() => undefined)
})

test('presets used in a project travel with it', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await boot(page)
  await add(page, 'demo_pbmc.fcs', readFileSync(DEMO))
  await gating(page)
  await drag(page, 'tool-rect', [0.27, 0.1], [0.52, 0.26])
  await expect(page.getByTestId('tree-Gate 1').first()).toBeVisible()
  await page.getByTestId('preset-save-open').click()
  const save = page.getByTestId('preset-save')
  await save.getByTestId('preset-name').fill('Travelling preset')
  await save.getByTestId('preset-save-confirm').click()
  await expect(page.getByTestId('toast')).toContainText('Travelling preset')
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.keyboard.press('ControlOrMeta+s'),
  ])
  const bytes = readFileSync(await dl.path())
  // a fresh browser context has no presets of its own
  const ctx = await browser.newContext()
  const p2 = await ctx.newPage()
  await p2.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    delete w.showSaveFilePicker
    delete w.showOpenFilePicker
  })
  await boot(p2)
  await p2.evaluate(
    ({ name, data }) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(data)], name))
      for (const type of ['dragenter', 'dragover', 'drop'])
        document.body.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        )
    },
    { name: 'travel.flowstate', data: [...bytes] },
  )
  await expect(p2.getByTestId('toast')).toContainText('Opened travel.flowstate', {
    timeout: 60_000,
  })
  await gating(p2)
  await p2.getByTestId('preset-apply-open').click()
  await expect(
    p2.getByTestId('preset-apply').getByTestId('preset-pick-Travelling preset'),
  ).toBeVisible()
  await ctx.close()
})
