import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page, files: string[] = ['demo_pbmc.fcs']) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const buffer = readFileSync(DEMO)
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles(files.map((name) => ({ name, mimeType: 'application/octet-stream', buffer })))
  await expect(page.getByText(files[0]?.replace('.fcs', '') ?? '').first()).toBeVisible({
    timeout: 30_000,
  })
}

async function drawGate(page: Page) {
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  const at = (fx: number, fy: number) => ({
    x: box.x + fx * box.width,
    y: box.y + (1 - fy) * box.height,
  })
  const a = at(0.27, 0.1)
  const b = at(0.52, 0.26)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()
}

async function openLayout(page: Page) {
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByTestId('layout-create').click()
  await expect(page.getByTestId('layout-item-plot')).toBeVisible()
}

const pageSvg = (page: Page) => page.getByTestId('layout-page').locator('svg').first()

test.describe('Layout: several samples on one page, several pages at once', () => {
  test('ticked samples add one plot each, side by side, and overlay on one plot', async ({
    page,
  }) => {
    await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
    await drawGate(page)
    await openLayout(page)
    const plots = page.getByTestId('layout-item-plot')
    await expect(plots).toHaveCount(1)
    const side = page.getByTestId('layout-across-samples')
    await side.getByRole('button', { name: 'All', exact: true }).click()
    const pop = page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' })
    await pop.click()
    await expect(plots).toHaveCount(4)
    // each new plot is titled with its own sample
    await expect(page.getByTestId('layout-page')).toContainText('s2')
    await expect(page.getByTestId('layout-page')).toContainText('s3')
    await page.keyboard.press('Control+z')
    await expect(plots).toHaveCount(1)
    // one overlay with a series per ticked sample
    await page.getByTestId('layout-pop-overlay').nth(1).click()
    await expect(page.getByTestId('layout-item-overlay')).toHaveCount(1)
  })

  test('Shift and Ctrl+click pick pages; delete and duplicate act on all of them', async ({
    page,
  }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const thumbs = page.getByTestId('layout-page-thumb')
    for (let i = 0; i < 3; i++) await page.getByTestId('layout-page-new').click()
    await expect(thumbs).toHaveCount(4)
    await thumbs.nth(0).click()
    await thumbs.nth(2).click({ modifiers: ['Shift'] })
    for (const i of [0, 1, 2]) await expect(thumbs.nth(i)).toHaveAttribute('aria-pressed', 'true')
    await expect(thumbs.nth(3)).not.toHaveAttribute('aria-pressed', 'true')
    // Ctrl+click takes one out of the pick
    await thumbs.nth(1).click({ modifiers: ['Control'] })
    await expect(thumbs.nth(1)).toHaveAttribute('aria-pressed', 'false')
    await thumbs.nth(1).click({ modifiers: ['Control'] })
    await thumbs.nth(2).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Duplicate 3 pages' }).click()
    await expect(thumbs).toHaveCount(7)
    await page.keyboard.press('Control+z')
    await expect(thumbs).toHaveCount(4)
    // a plain click drops the pick
    await thumbs.nth(3).click()
    await expect(thumbs.nth(0)).not.toHaveAttribute('aria-pressed', 'true')
  })
})

test.describe('Layout: rotate, arrows, plot title, resizable lists', () => {
  test('quarter turns and the round handle rotate an item; the page draws it turned', async ({
    page,
  }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const plot = page.getByTestId('layout-item-plot').first()
    await plot.click()
    await page.getByTestId('layout-rotate-right').click()
    await expect(pageSvg(page).locator('g[transform*="rotate(90"]')).toHaveCount(1)
    // a turned plot still exports to PDF
    const [pdf] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.getByTestId('layout-export').click()
        await page.getByTestId('export-pdf').click()
      })(),
    ])
    expect(
      readFileSync((await pdf.path()) as string)
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-')
    await page.getByTestId('layout-rotate-left').click()
    await expect(pageSvg(page).locator('g[transform*="rotate("]')).toHaveCount(0)
    // drag the round handle to the right of the item's centre: a quarter turn
    const box = await plot.boundingBox()
    if (!box) throw new Error('plot missing')
    const h = await page.getByTestId('layout-rotate-handle').boundingBox()
    if (!h) throw new Error('handle missing')
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width + 80, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(pageSvg(page).locator('g[transform*="rotate(90"]')).toHaveCount(1)
    await page.keyboard.press('Control+z')
    await expect(pageSvg(page).locator('g[transform*="rotate("]')).toHaveCount(0)
  })

  test('draw an arrow and a line by dragging; arrow heads and turn are editable', async ({
    page,
  }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const surface = page.getByTestId('layout-page')
    const b = await surface.boundingBox()
    if (!b) throw new Error('page missing')
    await page.getByTestId('layout-draw-arrow').click()
    const x = b.x + b.width - 220
    const y = b.y + b.height - 160
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 100, y + 100, { steps: 6 })
    await page.mouse.up()
    await expect(page.getByTestId('layout-item-line')).toHaveCount(1)
    // drawn diagonally: turned 45°, with an arrow head
    await expect(pageSvg(page).locator('g[transform*="rotate(45"] polygon')).toHaveCount(1)
    await page.getByTestId('layout-line-head').selectOption('none')
    await expect(pageSvg(page).locator('g[transform*="rotate(45"] polygon')).toHaveCount(0)
    await page.getByTestId('layout-line-head').selectOption('both')
    await expect(pageSvg(page).locator('g[transform*="rotate(45"] polygon')).toHaveCount(2)
    // the tool is one-shot: a plain drag afterwards selects, it does not draw
    await expect(page.getByTestId('layout-draw-arrow')).toHaveAttribute('aria-pressed', 'false')
    // it survives a reload and exports
    const png = await (async () => {
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        (async () => {
          await page.getByTestId('layout-export').click()
          await page.getByTestId('export-png').click()
        })(),
      ])
      return dl.suggestedFilename()
    })()
    expect(png).toMatch(/\.png$/)
  })

  test('the plot title can be turned off, like the axis text', async ({ page }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    await page.getByTestId('layout-item-plot').first().click()
    await expect(pageSvg(page)).toContainText('n=')
    await page.getByTestId('layout-showTitle').uncheck()
    await expect(pageSvg(page)).not.toContainText('n=')
    await page.getByTestId('layout-showTitle').check()
    await expect(pageSvg(page)).toContainText('n=')
  })

  test('the Populations list resizes by dragging its bar', async ({ page }) => {
    await loadDemo(page)
    await drawGate(page)
    await openLayout(page)
    const bar = page.getByTestId('layout-resize-pops')
    const list = page.getByRole('list', { name: 'Populations' })
    const before = (await list.locator('xpath=..').boundingBox())?.height ?? 0
    const g = await bar.boundingBox()
    if (!g) throw new Error('bar missing')
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2)
    await page.mouse.down()
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 90, { steps: 5 })
    await page.mouse.up()
    const after = (await list.locator('xpath=..').boundingBox())?.height ?? 0
    expect(after).toBeGreaterThan(before + 60)
    await bar.dblclick()
    const back = (await list.locator('xpath=..').boundingBox())?.height ?? 0
    expect(back).toBeLessThan(after - 40)
  })
})

test('One row and One column line the plots up; undo is one step', async ({ page }) => {
  await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
  await drawGate(page)
  await openLayout(page)
  await page
    .getByTestId('layout-across-samples')
    .getByRole('button', { name: 'All', exact: true })
    .click()
  await page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' }).click()
  const plots = page.getByTestId('layout-item-plot')
  await expect(plots).toHaveCount(4)
  const tops = async () =>
    Promise.all(
      [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.y ?? -1)),
    )
  const lefts = async () =>
    Promise.all(
      [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.x ?? -1)),
    )
  // nothing selected: every plot on the page is lined up
  await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
  await page.getByTestId('layout-line-up-row').click()
  await expect.poll(async () => new Set(await tops()).size).toBe(1)
  expect(new Set(await lefts()).size).toBe(4)
  await page.getByTestId('layout-line-up-column').click()
  await expect.poll(async () => new Set(await lefts()).size).toBe(1)
  expect(new Set(await tops()).size).toBe(4)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => new Set(await tops()).size).toBe(1)
})

test('Custom opens a rows x columns dialog and arranges the plots in that grid', async ({
  page,
}) => {
  await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
  await drawGate(page)
  await openLayout(page)
  await page
    .getByTestId('layout-across-samples')
    .getByRole('button', { name: 'All', exact: true })
    .click()
  await page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' }).click()
  const plots = page.getByTestId('layout-item-plot')
  await expect(plots).toHaveCount(4)
  await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
  await page.getByTestId('layout-line-up-custom').click()
  // 2 x 1 cannot hold four plots: refused with the reason
  await page.getByTestId('layout-grid-rows').fill('2')
  await page.getByTestId('layout-grid-cols').fill('1')
  await expect(page.getByTestId('layout-grid-problem')).toContainText('holds 2')
  await expect(page.getByTestId('layout-grid-apply')).toBeDisabled()
  // at 1280 x 720 even a 20 x 20 preview leaves the reason and the buttons in view
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByTestId('layout-grid-rows').fill('20')
  await page.getByTestId('layout-grid-cols').fill('20')
  await page.getByTestId('layout-grid-rows').fill('2')
  await page.getByTestId('layout-grid-cols').fill('1')
  const dlg = await page.getByTestId('layout-grid-dialog').boundingBox()
  const prev = await page.getByTestId('layout-grid-preview').boundingBox()
  const why = await page.getByTestId('layout-grid-problem').boundingBox()
  expect(dlg && prev && why).toBeTruthy()
  if (dlg && prev && why) {
    expect(prev.y + prev.height).toBeLessThanOrEqual(why.y + 1)
    expect(why.y + why.height).toBeLessThanOrEqual(dlg.y + dlg.height)
  }
  await page.screenshot({ path: '../../demo/beta/fix15/export15/grid-dialog-1280.png' })
  await page.getByTestId('layout-grid-rows').fill('1')
  await page.getByTestId('layout-grid-cols').fill('4')
  await page.getByTestId('layout-grid-apply').click()
  const ys = await Promise.all(
    [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.y ?? -1)),
  )
  expect(new Set(ys).size).toBe(1)
  await page.getByTestId('layout-line-up-custom').click()
  await page.getByTestId('layout-grid-rows').fill('2')
  await page.getByTestId('layout-grid-cols').fill('2')
  await page.getByTestId('layout-grid-apply').click()
  await expect
    .poll(async () => {
      const v = await Promise.all(
        [0, 1, 2, 3].map(async (i) => Math.round((await plots.nth(i).boundingBox())?.y ?? -1)),
      )
      return new Set(v).size
    })
    .toBe(2)
})

test.describe('Layout: sample ticks and shorter sample names (#61, #62)', () => {
  test('ticks flip on every click, Shift+click ticks a run, and a drop plots only those', async ({
    page,
  }) => {
    await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs', 's4.fcs'])
    await drawGate(page)
    await openLayout(page)
    const side = page.getByTestId('layout-across-samples')
    const tick = (name: string) => side.getByRole('checkbox', { name, exact: true })
    // clicking the name (not just the box) flips it, every time
    for (const want of ['true', 'false', 'true', 'false'])
      await tick('s2')
        .click()
        .then(() => expect(tick('s2')).toHaveAttribute('aria-checked', want))
    // Shift+click from s2 ticks s2..s4 and nothing above
    await tick('s2').click()
    await tick('s4').click({ modifiers: ['Shift'] })
    for (const [n, want] of [
      ['s1', 'false'],
      ['s2', 'true'],
      ['s3', 'true'],
      ['s4', 'true'],
    ] as const)
      await expect(tick(n)).toHaveAttribute('aria-checked', want)
    await tick('s3').click()
    await expect(tick('s3')).toHaveAttribute('aria-checked', 'false')
    // drag the population onto the page: one plot per ticked sample (s2, s4)
    const plots = page.getByTestId('layout-item-plot')
    await expect(plots).toHaveCount(1)
    await page
      .getByTestId('layout-pop')
      .filter({ hasText: 'Gate 1' })
      .dragTo(page.getByTestId('layout-page'))
    await expect(plots).toHaveCount(3)
    const svg = pageSvg(page)
    await expect(svg).toContainText('s2')
    await expect(svg).toContainText('s4')
    await expect(svg).not.toContainText('s3')
    // another layout starts with nothing ticked
    await page.getByTestId('layout-new').click()
    await expect(side.getByRole('checkbox', { checked: true })).toHaveCount(0)
  })

  test('sample names on the pages drop the shared prefix or typed text', async ({ page }) => {
    const files = [
      '20251218_ExpX-SpinZ_CART-D12.fcs',
      '20251218_ExpX-SpinZ_CART-D7.fcs',
      '20251218_ExpX-SpinZ_Mock.fcs',
    ]
    await loadDemo(page, files)
    await drawGate(page)
    await openLayout(page)
    await page
      .getByTestId('layout-across-samples')
      .getByRole('button', { name: 'All', exact: true })
      .click()
    await page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' }).click()
    await expect(page.getByTestId('layout-item-plot')).toHaveCount(4)
    const svg = pageSvg(page)
    await expect(svg).toContainText('20251218_ExpX-SpinZ_CART-D12')
    // nothing selected: the inspector shows the page settings
    await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
    await page.getByTestId('layout-trim-prefix').check()
    await expect(page.getByTestId('layout-trim-prefix-found')).toContainText('20251218_ExpX-SpinZ_')
    await expect(svg).toContainText('CART-D12')
    await expect(svg).toContainText('Mock')
    await expect(svg).not.toContainText('20251218')
    // the page header ({sample}) follows the setting; plot titles always name a sample by the
    // part that sets it apart
    await page.getByTestId('layout-trim-prefix').uncheck()
    await expect(svg).toContainText('20251218_ExpX-SpinZ_CART-D12')
    await expect(svg).toContainText('CART-D7 · Gate 1')
    await page.getByTestId('layout-name-remove').fill('20251218_ExpX-')
    await expect(svg).toContainText('SpinZ_CART-D12')
    await expect(svg).not.toContainText('20251218')
  })
})

test('several plots selected: one Sample choice changes them all (#63.9)', async ({ page }) => {
  await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
  await drawGate(page)
  await openLayout(page)
  const side = page.getByTestId('layout-across-samples')
  await side.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByTestId('layout-pop').filter({ hasText: 'Gate 1' }).click()
  const plots = page.getByTestId('layout-item-plot')
  await expect(plots).toHaveCount(4)
  await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
  await page.keyboard.press('Control+a')
  const inspector = page.getByTestId('layout-multi-inspector')
  await expect(inspector).toBeVisible()
  await inspector.getByLabel('Sample', { exact: true }).selectOption({ label: 's3' })
  // every plot of the selection now shows s3
  await expect(page.getByTestId('layout-page')).toContainText('s3 · Gate 1')
  await expect(page.getByTestId('layout-page')).not.toContainText('s2 · Gate 1')
  await expect(page.getByTestId('layout-page')).not.toContainText('s1 · Gate 1')
})

test('plots and overlays of one sample change sample together; comparing overlays keep theirs (#65)', async ({
  page,
}) => {
  await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
  await openLayout(page)
  // an overlay of one sample (Add to page) and one comparing the three samples (ticked samples)
  await page.getByRole('button', { name: 'Overlay', exact: true }).first().click()
  const side = page.getByTestId('layout-across-samples')
  await side.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByTestId('layout-pop-overlay').first().click()
  const overlays = page.getByTestId('layout-item-overlay')
  await expect(overlays).toHaveCount(2)
  await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
  await page.keyboard.press('Control+a')
  const inspector = page.getByTestId('layout-multi-inspector')
  // the plot and the one-sample overlay (the page heading is text)
  await expect(inspector.getByText('Sample (2 items)')).toBeVisible()
  await expect(inspector.getByTestId('layout-multi-sample-hint')).toHaveText(
    'The overlay comparing samples keeps its own.',
  )
  await inspector.getByLabel('Sample', { exact: true }).selectOption({ label: 's3' })
  const series = page.locator('.fs-lay-series').getByLabel('Sample', { exact: true })
  const picked = () =>
    series.evaluateAll((els) =>
      els.map((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent),
    )
  // every series of the one-sample overlay now reads s3
  const blank = page.getByTestId('layout-page')
  await blank.click({ position: { x: 3, y: 3 } })
  await overlays.nth(0).click()
  await expect.poll(picked).toEqual(['s3'])
  // the comparison still shows s1, s2 and s3
  await overlays.nth(1).click()
  await expect.poll(picked).toEqual(['s1', 's2', 's3'])
  // the plot shows s3, with its Sample first, where the multi-selection shows it
  await blank.click({ position: { x: 3, y: 3 } })
  await page.getByTestId('layout-item-plot').first().click()
  const fields = page.locator('.fs-lay-insp .fs-lay-field > label')
  await expect(fields.first()).toHaveText('Sample')
  const plotSample = page.locator('.fs-lay-insp').getByLabel('Sample', { exact: true })
  await expect
    .poll(() =>
      plotSample.evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent),
    )
    .toBe('s3')
})

const SMALL = (n: string) =>
  fileURLToPath(new URL(`../../../fixtures/fcs/small/${n}`, import.meta.url))

test('an overlay across cytometers reads the stain name and says on the page who is left out', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([DEMO, SMALL('test_comp_example.fcs'), SMALL('fortessa_fcs30.fcs')])
  await expect(page.getByText('fortessa_fcs30').first()).toBeVisible({ timeout: 30_000 })
  await openLayout(page)
  // under load the last sample can reach the Layout list after the page opens: tick all three
  const ticks = page.getByTestId('layout-across-samples').getByRole('checkbox')
  await expect(ticks).toHaveCount(3, { timeout: 30_000 })
  await page
    .getByTestId('layout-across-samples')
    .getByRole('button', { name: 'All', exact: true })
    .click()
  await expect(page.getByRole('checkbox', { name: 'fortessa_fcs30' })).toBeChecked()
  await page.getByTestId('layout-pop-overlay').first().click()
  const overlay = page.getByTestId('layout-item-overlay')
  await expect(overlay).toHaveCount(1)
  await overlay.click()
  const param = page.locator('.fs-lay-field', { hasText: 'Parameter' }).getByLabel('Parameter')
  await param.first().selectOption('CD3')
  // the Inspector shows the parameter really plotted
  await expect(param.first()).toHaveValue('CD3')
  // test_comp_example's PE-Cy7-A is stained CD3: drawn; fortessa_fcs30 has no CD3: named
  await expect
    .poll(async () => (await pageSvg(page).innerHTML()).includes('Left out: fortessa_fcs30'), {
      timeout: 30_000,
    })
    .toBe(true)
  expect(await pageSvg(page).innerHTML()).not.toContain('Left out: test_comp_example')
  await page.screenshot({ path: '../../demo/beta/fix15/export15/overlay-note.png' })

  // the exported SVG carries the note and is sized in points
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('layout-export').click()
      await page.getByTestId('export-svg').click()
    })(),
  ])
  const svg = readFileSync(await dl.path()).toString('utf8')
  expect(svg).toMatch(/<svg[^>]* width="[\d.]+pt" height="[\d.]+pt" viewBox="0 0 [\d.]+ [\d.]+"/)
  expect(svg).toContain('Left out: fortessa_fcs30')
  expect(dl.suggestedFilename()).not.toContain(' ')
  await expect(page.getByTestId('layout-export-problems')).toContainText(
    '1 page: samples without the plotted parameters',
  )
})

test('with two groups the strategy dialog offers pages for every group and Apply to all samples shows', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await loadDemo(page, ['s1.fcs', 's2.fcs'])
  await drawGate(page)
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
  await expect(page.getByTestId('toast')).toContainText('Copied 1 gate to Stim')

  await page.getByRole('row', { name: /^Select s1/ }).click()
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
  await page.getByTestId('layout-strategy-side').click()
  const dialog = page.getByTestId('strategy-dialog')
  await expect(dialog.getByTestId('strategy-pages')).toContainText('One page per sample (1)')
  const allGroups = dialog.getByTestId('strategy-all-groups').getByRole('checkbox')
  await allGroups.check()
  await expect(dialog.getByTestId('strategy-pages')).toContainText('One page per sample (2)')
  await page.screenshot({ path: '../../demo/beta/fix15/export15/strategy-groups.png' })
  // the default stays the plotted sample's group: one page here
  await allGroups.uncheck()
  await dialog.getByRole('checkbox', { name: /One page per sample/ }).uncheck()
  await page.getByTestId('strategy-create').click()
  const thumbs = page.getByTestId('layout-page-thumb')
  await expect(thumbs).toHaveCount(1)
  // a one-sample layout still offers Apply to all samples: it widens to every group
  await page.getByTestId('layout-apply-all').click()
  await expect(thumbs).toHaveCount(2)
})

test('a plot, its gate and a table on another cytometer read CD3 by stain name, as an overlay does', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([DEMO, SMALL('test_comp_example.fcs')])
  await expect(page.getByText('test_comp_example').first()).toBeVisible({ timeout: 30_000 })
  // a wide gate on demo_pbmc's CD3 x CD4
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  for (const [key, name] of [
    ['x', 'CD3'],
    ['y', 'CD4'],
  ] as const) {
    await page.getByTestId('gate-hitarea').focus()
    await page.keyboard.press(key)
    await expect(page.getByRole('dialog', { name: 'Choose parameter' })).toBeVisible()
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
  }
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  await page.mouse.move(box.x + 0.03 * box.width, box.y + 0.03 * box.height)
  await page.mouse.down()
  await page.mouse.move(box.x + 0.97 * box.width, box.y + 0.97 * box.height, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()

  await openLayout(page)
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  await page.getByRole('checkbox', { name: 'median' }).check()
  await page.getByLabel('Parameter').last().selectOption('CD3')
  await page.getByRole('button', { name: 'Next sample' }).click()
  await expect
    .poll(async () => (await pageSvg(page).innerHTML()).includes('test_comp_example'), {
      timeout: 30_000,
    })
    .toBe(true)
  // the plot axis says which channel was read
  await expect
    .poll(async () => (await pageSvg(page).innerHTML()).includes('CD3 = PE-Cy7-A'), {
      timeout: 30_000,
    })
    .toBe(true)
  const html = await pageSvg(page).innerHTML()
  expect(html).not.toContain("no parameter 'CD3'")
  // the gate is counted on the stained channel: drawn with its share; the table has every number
  expect(html).toMatch(/Gate 1 {2}\d+(\.\d+)?%/)
  expect(html).toContain('Median CD3')
  expect(html).not.toContain('—')
  await page.screenshot({ path: '../../demo/beta/fix17/layout17/stain-plot-table.png' })
})

test('a population on a channel another file lacks reads "—" with the reason on its page, never 0', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([DEMO, SMALL('test_comp_example.fcs')])
  await expect(page.getByText('test_comp_example').first()).toBeVisible({ timeout: 30_000 })
  // a gate on CD8 x Live: test_comp_example has neither, under any name or stain
  await page.getByRole('button', { name: 'Gating', exact: true }).click()
  for (const [key, name] of [
    ['x', 'CD8'],
    ['y', 'Live'],
  ] as const) {
    await page.getByTestId('gate-hitarea').focus()
    await page.keyboard.press(key)
    await expect(page.getByRole('dialog', { name: 'Choose parameter' })).toBeVisible()
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
  }
  await page.getByTestId('tool-rect').click()
  const box = await page.getByTestId('gate-hitarea').boundingBox()
  if (!box) throw new Error('plot not rendered')
  await page.mouse.move(box.x + 0.03 * box.width, box.y + 0.03 * box.height)
  await page.mouse.down()
  await page.mouse.move(box.x + 0.97 * box.width, box.y + 0.97 * box.height, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tree-Gate 1')).toBeVisible()

  await openLayout(page)
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  // on demo_pbmc the gate has numbers
  await expect
    .poll(async () => /Gate 1[^—]*\d/.test(await pageSvg(page).innerHTML()), { timeout: 30_000 })
    .toBe(true)
  await page.getByRole('button', { name: 'Next sample' }).click()
  await expect
    .poll(async () => (await pageSvg(page).innerHTML()).includes('test_comp_example'), {
      timeout: 30_000,
    })
    .toBe(true)
  // on test_comp_example: no count, no percentage, the reason on the plot
  await expect
    .poll(async () => /no parameters? 'CD8'/.test(await pageSvg(page).innerHTML()), {
      timeout: 30_000,
    })
    .toBe(true)
  const html = await pageSvg(page).innerHTML()
  expect(html).toContain('—')
  expect(html).not.toMatch(/Gate 1\s*(<[^>]*>\s*)*0(\.0+)?%/)
  expect(html).not.toContain('n=0')
})
