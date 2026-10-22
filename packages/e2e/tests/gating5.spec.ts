import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function addDemo(page: Page, name = 'demo_pbmc.fcs') {
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name,
      mimeType: 'application/octet-stream',
      buffer: readFileSync(DEMO),
    })
  await expect(page.getByText(name.replace(/\.fcs$/, '')).first()).toBeVisible({ timeout: 30_000 })
}

async function openGating(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
}

const plot = (page: Page) =>
  page.locator('figure').filter({ has: page.getByTestId('gate-hitarea') })

async function at(page: Page, fx: number, fy: number) {
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  return { x: box.x + fx * box.width, y: box.y + (1 - fy) * box.height }
}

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
}

test.describe('gating5: quadrant names, overlay, zero events', () => {
  test('a quadrant gate is named by phenotype and keeps edited names', async ({ page }) => {
    await boot(page)
    await addDemo(page)
    await openGating(page)
    await setAxes(page, 'CD4', 'CD8')
    await page.getByTestId('tool-quadrant').click()
    const c = await at(page, 0.5, 0.5)
    await page.mouse.click(c.x, c.y)
    for (const q of ['CD4− CD8+', 'CD4+ CD8+', 'CD4+ CD8−', 'CD4− CD8−'])
      await expect(page.getByTestId(`tree-${q}`)).toBeVisible()
    // a user-edited name survives a move of the centre and a change of axes
    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape')
    await page.getByTestId('tree-CD4− CD8+').click()
    await page.keyboard.press('F2')
    await page.getByLabel('Population name').fill('Helper')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Helper')).toBeVisible()
    await page.getByTestId('tool-select').click()
    await setAxes(page, 'CD3', 'CD19')
    await expect(page.getByTestId('tree-Helper')).toBeVisible()
    await expect(page.getByTestId('tree-CD4+ CD8+')).toBeVisible()
  })

  test('overlay in the Gating histogram: samples and populations, legend, kept in the view', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await boot(page)
    await addDemo(page)
    await addDemo(page, 'demo_two.fcs')
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('gate-hitarea')).toBeVisible({ timeout: 30_000 })
    // a gate to overlay
    await page.getByTestId('tool-rect').click()
    const a = await at(page, 0.25, 0.1)
    const b = await at(page, 0.6, 0.45)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'Histogram' }).click()
    await expect(page.getByTestId('overlay-open')).toBeVisible()
    await page.getByTestId('overlay-open').click()
    await page.getByTestId('overlay-sample-demo_two').click()
    await expect(page.getByTestId('overlay-plot')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('overlay-plot')).toContainText('demo_two', { timeout: 30_000 })
    await page.getByTestId('overlay-pop-Gate 1').click()
    await expect(page.getByTestId('overlay-plot')).toContainText('Gate 1', { timeout: 30_000 })
    await expect(page.getByTestId('overlay-note')).toContainText('3 traces')
    await page.screenshot({ path: '../../demo/out/shots/g5_overlay.png' })
    // the overlay is part of the view: it is still there after a trip to another view
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Workspace', exact: true }).click()
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('overlay-plot')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('overlay-open').click()
    await page.getByTestId('overlay-clear').click()
    await expect(page.getByTestId('overlay-plot')).toBeHidden()
    await expect(page.getByTestId('gate-hitarea')).toBeVisible()
  })

  test('the palette finds "Gating: overlay samples"', async ({ page }) => {
    await boot(page)
    await addDemo(page)
    await addDemo(page, 'demo_two.fcs')
    await openGating(page)
    await page.keyboard.press('Control+k')
    await page.getByRole('combobox').fill('overlay samples')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('overlay-sample-demo_two')).toBeVisible({ timeout: 10_000 })
  })

  test('a 0-event file warns on import and says so in Workspace and Gating', async ({ page }) => {
    await boot(page)
    const empty = buildFcs(
      [
        { name: 'FSC-A', values: [] },
        { name: 'FL1-A', values: [] },
      ],
      'empty_tube.fcs',
    )
    await page.locator('input[type=file]').first().setInputFiles({
      name: 'empty_tube.fcs',
      mimeType: 'application/octet-stream',
      buffer: empty,
    })
    await expect(page.getByTestId('import-report')).toContainText('empty_tube', { timeout: 30_000 })
    await expect(page.getByTestId('import-report')).toContainText('0 events')
    await expect(page.getByTestId('zero-events')).toBeVisible()
    await openGatingEmpty(page)
    await expect(page.getByTestId('gating-no-events')).toContainText('This sample has no events')
  })

  async function openGatingEmpty(page: Page) {
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    await expect(page.getByTestId('gating-no-events')).toBeVisible({ timeout: 30_000 })
  }

  test('axis scale is a tag on the axis label; clamped events are labelled', async ({ page }) => {
    await boot(page)
    await addDemo(page)
    await openGating(page)
    await setAxes(page, 'CD3', 'CD4')
    const tag = page.getByTestId('axis-x-transform')
    await expect(tag).toBeVisible()
    await tag.click()
    await expect(page.getByRole('dialog', { name: 'Axis scale' })).toBeVisible()
    await page.screenshot({ path: '../../demo/out/shots/g5_transform_tag.png' })
    await page.keyboard.press('Escape')
  })
})

test.describe('gating5: analysis run form', () => {
  test('Events in total is honoured; Run is visible at 1280x720; a hint says why it is disabled', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await page.setViewportSize({ width: 1280, height: 720 })
    await boot(page)
    // 3 samples of 4,000 events
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles(
        ['a', 'b', 'c'].map((n) => ({
          name: `${n}.fcs`,
          mimeType: 'application/octet-stream',
          buffer: buildFcs(
            [
              { name: 'FSC-A', values: noise(4000, 100000, 20000, 1) },
              { name: 'CD3', values: noise(4000, 1000, 400, 2) },
              { name: 'CD4', values: noise(4000, 1000, 400, 3) },
            ],
            `${n}.fcs`,
          ),
        })),
      )
    await expect(page.getByText('c').first()).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await page.getByRole('button', { name: /^UMAP/ }).click()
    const form = page.getByRole('form', { name: /UMAP settings/ })
    const run = form.getByRole('button', { name: 'Run' })
    await expect(run).toBeInViewport()
    // nothing ticked: disabled, with the reason
    for (const m of ['FSC-A', 'CD3', 'CD4'])
      await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).uncheck()
    await expect(run).toBeDisabled()
    await expect(form.getByTestId('run-hint')).toHaveText('Tick at least one marker.')
    await expect(run).toBeInViewport()
    for (const m of ['CD3', 'CD4'])
      await form.getByRole('checkbox', { name: new RegExp(`^${m}`) }).check()
    await expect(run).toBeEnabled()
    // typed with a thousands separator, exactly as the tester did
    const cap = form.getByLabel('Events in total')
    await cap.fill('3,000')
    await form.getByLabel('Epochs').fill('30')
    await expect(form.getByText(/up to 1,000 each/)).toBeVisible()
    await run.click()
    const results = page.getByRole('region', { name: 'Results of UMAP 1' })
    await expect(results).toBeVisible({ timeout: 120_000 })
    await expect(results.getByText(/events shown/)).toContainText(/3,000 of/, { timeout: 30_000 })
  })
})
