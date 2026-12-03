import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

const root = path.resolve(import.meta.dirname, '../../../fixtures')

test('import a FlowJo workspace and verify counts against FlowJo', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('fcs-input')
    .setInputFiles(path.join(root, 'fcs/small/test_data_diamond_01.fcs'))
  await expect(page.getByRole('row', { name: /^Select test_data_diamond_01/ })).toBeVisible({
    timeout: 30_000,
  })

  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/simple_diamond_example_quad_gate.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('matched by')
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()

  const summary = page.getByTestId('wsp-summary')
  await expect(summary).toBeVisible({ timeout: 60_000 })
  await expect(summary).toContainText('0 differ')
  await expect(page.getByRole('table', { name: 'Verification' })).toContainText('(all events)')
  expect(errors).toEqual([])
})

test('a workspace whose FCS file is missing says so and cannot import', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/test_data_diamond_biex_rect.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('needs FCS file')
  await expect(review.getByRole('button', { name: /^Import into 0 samples/ })).toBeDisabled()
})

for (const [wsp, fcs, populations] of [
  ['test_data_diamond_biex_rect', 'test_data_diamond_01.fcs', 'upper_right'],
  ['test_data_diamond_asinh_rect', 'test_data_diamond_01.fcs', 'upper_right'],
  ['single_ellipse_51_events', 'data_set_simple_line_100.fcs', 'ellipse1'],
] as const) {
  test(`FlowState counts equal FlowJo's for ${wsp}`, async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByTestId('fcs-input').setInputFiles(path.join(root, 'fcs/small', fcs))
    await expect(
      page.getByRole('row', { name: new RegExp(`^Select ${fcs.replace('.fcs', '')}`) }),
    ).toBeVisible({
      timeout: 30_000,
    })
    await page.getByTestId('wsp-input').setInputFiles(path.join(root, `wsp/${wsp}.wsp`))
    const review = page.getByRole('region', { name: 'FlowJo import review' })
    await expect(review).toBeVisible({ timeout: 30_000 })
    await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
    const table = page.getByRole('table', { name: 'Verification' })
    await expect(table).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('wsp-summary')).toContainText('2 exact')
    await expect(page.getByTestId('wsp-summary')).toContainText('0 differ')
    await expect(table).toContainText(populations)
  })
}

async function start(page: import('@playwright/test').Page, fcs: string[]) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  for (const f of fcs) {
    await page.getByTestId('fcs-input').setInputFiles(path.join(root, 'fcs/small', f))
    await expect(
      page.getByRole('row', { name: new RegExp(`^Select ${f.replace('.fcs', '')}`) }),
    ).toBeVisible({ timeout: 30_000 })
  }
}

test('gates on parameters the mapped sample lacks are flagged before import and skipped on request', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await start(page, ['fortessa_fcs30.fcs'])
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/test_data_diamond_biex_rect.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await review.getByRole('combobox').first().selectOption({ index: 1 })
  await expect(review.getByTestId('wsp-missing')).toContainText(
    /missing parameters: channel_A, channel_B \(1 gate affected\)/,
  )
  const importBtn = review.getByRole('button', { name: /^Import into 1 sample/ })
  await expect(importBtn).toBeDisabled()
  await expect(review.getByTestId('wsp-blocked')).toBeVisible()
  await review.getByLabel('Import anyway, skipping those gates').check()
  // a different file (200,000 events in the workspace): needs its own confirmation
  await expect(review.getByTestId('wsp-mismatch')).toContainText('in the workspace')
  await expect(importBtn).toBeDisabled()
  await review.getByLabel('Use this file anyway').check()
  await expect(importBtn).toBeEnabled()
  await importBtn.click()
  const table = page.getByRole('table', { name: 'Verification' })
  await expect(table).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('wsp-summary')).toContainText('1 not evaluated')
  await expect(table).toContainText('not evaluated (missing channel_A, channel_B)')
  await expect(page.getByText(/has no channel_A, channel_B: 1 gate not imported/)).toBeVisible()
  await page.getByRole('button', { name: 'Open Gating' }).click()
  await expect(page.locator('[data-testid^="tree-"]')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Gating-ML on a sample without its parameters or matrix detectors cannot import silently', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await start(page, ['test_comp_example.fcs'])
  await page.getByTestId('wsp-input').setInputFiles(path.join(root, 'wsp/gml/8_color_ICS.xml'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review.getByRole('heading')).toHaveText('Gating-ML file “8_color_ICS.xml”')
  await expect(review.getByTestId('wsp-missing')).toContainText('compensation cannot be applied')
  await expect(review.getByRole('button', { name: /^Import into 1 sample/ })).toBeDisabled()
  expect(errors).toEqual([])
})

test('Gating-ML applies into the current group and sets the scales it gates on', async ({
  page,
}) => {
  await start(page, ['facscalibur_hts.fcs'])
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/gml/gml_transform_logicle_range4_gate.xml'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  const summary = page.getByRole('region', { name: 'Gating-ML import summary' })
  await expect(summary).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('wsp-summary')).toContainText('1 gate created')
  await expect(page.getByTestId('wsp-summary')).toContainText('1 sample scales set')
  await expect(summary.getByRole('list', { name: 'Created settings' })).toContainText(
    'FL1-H shown on a logicle scale',
  )
  await expect(page.getByRole('listbox', { name: 'Groups' })).not.toContainText('Gating-ML')
  await summary.getByRole('button', { name: 'Open Gating' }).click()
  await expect(page.locator('[data-testid^="tree-"]')).toHaveCount(1, { timeout: 30_000 })
})

test('Gating-ML complements are not populations; gates on missing channels are skipped on request', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await start(page, ['facscalibur_hts.fcs'])
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/gml/gml_boolean_and3_complement_gate.xml'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review.getByTestId('wsp-missing')).toContainText(
    'missing parameter: FL4-H (2 gates affected)',
  )
  await review.getByLabel('Import anyway, skipping those gates').check()
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  const summary = page.getByRole('region', { name: 'Gating-ML import summary' })
  await expect(summary).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('wsp-summary')).toContainText('2 gates created')
  await expect(page.getByTestId('wsp-summary')).toContainText('2 not evaluated')
  const table = summary.getByRole('table', { name: 'Created populations' })
  await expect(table).toContainText('not evaluated (missing FL4-H)')
  await expect(table).not.toContainText('not Ellipse1')
  await summary.getByRole('button', { name: 'Open Gating' }).click()
  await expect(page.locator('[data-testid^="tree-"]')).toHaveCount(2, { timeout: 30_000 })
  expect(errors).toEqual([])
})

test('re-importing the same workspace offers replace, keep both or skip', async ({ page }) => {
  await start(page, ['test_data_diamond_01.fcs'])
  const wsp = path.join(root, 'wsp/simple_diamond_example_quad_gate.wsp')
  await page.getByTestId('wsp-input').setInputFiles(wsp)
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  await expect(page.getByTestId('wsp-summary')).toContainText('0 differ', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Close' }).click()

  await page.getByTestId('wsp-input').setInputFiles(wsp)
  await expect(review).toBeVisible({ timeout: 30_000 })
  const dup = review.getByTestId('wsp-duplicates')
  await expect(dup).toContainText('4 populations already exist')
  await expect(dup.getByRole('radio', { name: /^Skip/ })).toBeChecked()
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  await expect(page.getByTestId('wsp-summary')).toContainText('5 exact', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Open Gating' }).click()
  await expect(page.locator('[data-testid^="tree-"]')).toHaveCount(4, { timeout: 30_000 })

  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  await page.getByTestId('wsp-input').setInputFiles(wsp)
  await expect(review).toBeVisible({ timeout: 30_000 })
  await review
    .getByTestId('wsp-duplicates')
    .getByRole('radio', { name: /^Keep both/ })
    .check()
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  await expect(page.getByTestId('wsp-summary')).toContainText('5 exact', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Open Gating' }).click()
  await expect(page.locator('[data-testid^="tree-"]')).toHaveCount(8, { timeout: 30_000 })
})

test('import review fits a 1280x720 window and a disabled import looks disabled', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await start(page, [])
  await page.getByTestId('wsp-input').setInputFiles(path.join(root, 'wsp/8_color_ICS.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: path.resolve(root, '../demo/out/shots/wsp_fix_1280_review.png') })
  // the panel stays inside the main area; wide tables scroll inside it instead of being clipped
  const main = await page.getByRole('main').boundingBox()
  const box = await review.boundingBox()
  expect(box && main && box.x + box.width <= main.x + main.width + 1).toBe(true)
  const fits = await review.getByRole('table', { name: 'Sample mapping' }).evaluate((t) => {
    const wrap = t.parentElement as HTMLElement
    const style = getComputedStyle(wrap)
    return wrap.scrollWidth <= wrap.clientWidth + 1 || style.overflowX === 'auto'
  })
  expect(fits).toBe(true)
  const btn = review.getByRole('button', { name: /^Import into 0 samples/ })
  await expect(btn).toBeDisabled()
  const bg = await btn.evaluate((e) => getComputedStyle(e).backgroundColor)
  const accent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--fs-accent').trim(),
  )
  expect(bg).not.toBe(accent)
})

const diamond = (name: string) => ({
  name,
  mimeType: 'application/octet-stream',
  buffer: readFileSync(path.join(root, 'fcs/small/test_data_diamond_01.fcs')),
})

test('quadrants with thresholds on tied integer values partition events and match FlowJo exactly', async ({
  page,
}) => {
  // Sample B has tailored quads at channel_A = 30000 and channel_B = 70000: 4 events sit on them.
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('fcs-input')
    .setInputFiles([diamond('diamond_A.fcs'), diamond('diamond_B.fcs')])
  await expect(page.getByRole('row', { name: /^Select diamond_B/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByTestId('wsp-input').setInputFiles(path.join(root, 'wsp/tailored_quad_ties.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  // both samples are in All Samples and Stim: one group is kept, both memberships are reported
  await expect(review.getByTestId('wsp-groups-note')).toContainText(
    '2 samples are in more than one',
  )
  await expect(review.getByRole('table', { name: 'Sample mapping' })).toContainText('All Samples')
  await review.getByRole('button', { name: /^Import into 2 samples/ }).click()
  const table = page.getByRole('table', { name: 'Verification' })
  await expect(table).toBeVisible({ timeout: 60_000 })
  const summary = page.getByTestId('wsp-summary')
  await expect(summary).toContainText('10 exact')
  await expect(summary).toContainText('0 differ')
  await expect(summary).not.toContainText('differ slightly')
  const row = (q: string) =>
    table.getByRole('row').filter({ hasText: 'diamond_B' }).filter({ hasText: q })
  for (const [q, n] of [
    ['Q1', '10,000'],
    ['Q2', '50,001'],
    ['Q3', '89,999'],
    ['Q4', '50,000'],
  ])
    await expect(row(q)).toContainText(n)
  await page.getByRole('button', { name: 'Close' }).click()
  // the tailored sample says so, and can go back to the group's gates
  const b = page.getByRole('row', { name: /^Select diamond_B/ })
  await expect(b.getByTestId('tailored-badge')).toHaveText('tailored 4')
  await expect(
    page.getByRole('row', { name: /^Select diamond_A/ }).getByTestId('tailored-badge'),
  ).toHaveCount(0)
  await b.click()
  const tailored = page.getByTestId('tailored-gates')
  await expect(tailored).toContainText('This sample has its own version of 4 gates')
  await tailored.getByRole('button', { name: 'Revert to group gate' }).first().click()
  await expect(b.getByTestId('tailored-badge')).toHaveText('tailored 3')
  expect(errors).toEqual([])
})

test('a workspace sample mapped to a file with another event count needs confirmation', async ({
  page,
}) => {
  await start(page, ['data_set_simple_line_100.fcs'])
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/simple_diamond_example_quad_gate.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await review.getByRole('combobox').first().selectOption({ index: 1 })
  await expect(review.getByTestId('wsp-mismatch')).toContainText(
    '100 events in the FCS file, 200,000 in the workspace',
  )
  await expect(review.getByTestId('wsp-identity')).toContainText('1 FCS file does not match')
  const importBtn = review.getByRole('button', { name: /^Import into 1 sample/ })
  await expect(importBtn).toBeDisabled()
  await review.getByLabel('Use this file anyway').check()
  await expect(importBtn).toBeEnabled()
  // choosing no file clears the question
  await review.getByRole('combobox').first().selectOption({ index: 0 })
  await expect(review.getByTestId('wsp-mismatch')).toHaveCount(0)
})

test('a FlowJo workspace handed to "Import FCS files" opens the workspace review', async ({
  page,
}) => {
  await start(page, ['data_set_simple_line_100.fcs'])
  await page
    .getByTestId('fcs-input')
    .setInputFiles(path.join(root, 'wsp/single_ellipse_51_events.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review).toContainText('matched by')
  await expect(page.getByText('Not an FCS file')).toHaveCount(0)
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  await expect(page.getByTestId('wsp-summary')).toContainText('2 exact', { timeout: 60_000 })
})

test('Gating-ML with no gate that can be created cannot be imported, and says why', async ({
  page,
}) => {
  await start(page, ['facscalibur_hts.fcs'])
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/gml/gml_ellipsoid3d_gate.xml'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review.getByTestId('wsp-nothing')).toContainText('Nothing to import')
  await expect(review.getByRole('button', { name: /^Import into 1 sample/ })).toBeDisabled()
})

test('FCS files and their workspace in one pick: the FCS files load first and are matched', async ({
  page,
}) => {
  await start(page, [])
  await page
    .getByTestId('fcs-input')
    .setInputFiles([
      path.join(root, 'fcs/small/test_data_diamond_01.fcs'),
      path.join(root, 'wsp/simple_diamond_example_quad_gate.wsp'),
    ])
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review.getByTestId('wsp-reason')).toContainText('matched by')
  await expect(review).not.toContainText('needs FCS file')
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  await expect(page.getByTestId('wsp-summary')).toContainText('0 differ', { timeout: 60_000 })
})

test('picking another file for a workspace sample says "chosen manually", not "matched by"', async ({
  page,
}) => {
  await start(page, ['test_data_diamond_01.fcs', 'data_set_simple_line_100.fcs'])
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/single_ellipse_51_events.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await expect(review).toBeVisible({ timeout: 30_000 })
  await expect(review.getByTestId('wsp-reason')).toContainText('matched by file name')
  const select = review.getByRole('combobox').first()
  await select.selectOption({ label: 'test_data_diamond_01 (200,000 events)' })
  await expect(review.getByTestId('wsp-reason')).toHaveText('chosen manually')
  await expect(review.getByTestId('wsp-mismatch')).toBeVisible()
  await expect(select).toHaveAttribute('title', 'test_data_diamond_01 (200,000 events)')
  // the whole option text fits in the dropdown
  const clipped = await select.evaluate((s) => s.scrollWidth > s.clientWidth + 1)
  expect(clipped).toBe(false)
})

test('a FlowJo import with multi-group samples shows their groups and undoes as one named step', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page
    .getByTestId('fcs-input')
    .setInputFiles([diamond('diamond_A.fcs'), diamond('diamond_B.fcs')])
  await expect(page.getByRole('row', { name: /^Select diamond_B/ })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByTestId('wsp-input').setInputFiles(path.join(root, 'wsp/tailored_quad_ties.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await review.getByRole('button', { name: /^Import into 2 samples/ }).click()
  await expect(page.getByTestId('wsp-summary')).toContainText('10 exact', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('columnheader', { name: /FlowJo groups/ })).toBeVisible()
  await expect(page.getByLabel('FlowJo groups for diamond_B')).toHaveValue(/All Samples/)
  await expect(page.getByTestId('flowjo-groups-hint')).toContainText(
    'moved to the groups that own their gates',
  )
  await page.getByRole('row', { name: /^Select diamond_A/ }).click()
  await page.keyboard.press('Control+z')
  await expect(page.getByTestId('toast')).toContainText('Undid: Import FlowJo workspace')
  await page.keyboard.press('Control+Shift+z')
  await expect(page.getByTestId('toast')).toContainText('Redid: Import FlowJo workspace')
})

test('gates exported as Gating-ML read back with the same counts', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await start(page, ['test_data_diamond_01.fcs'])
  await page
    .getByTestId('wsp-input')
    .setInputFiles(path.join(root, 'wsp/simple_diamond_example_quad_gate.wsp'))
  const review = page.getByRole('region', { name: 'FlowJo import review' })
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  await expect(page.getByTestId('wsp-summary')).toContainText('0 differ', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Open Gating' }).click()
  await expect(page.locator('[data-testid^="tree-"]')).toHaveCount(4, { timeout: 30_000 })

  // Gating › More › Export gates as Gating-ML…
  await page.getByTestId('gating-more').click()
  await page.getByTestId('gating-export-gml').click()
  const dialog = page.getByTestId('gatingml-export')
  await expect(dialog).toContainText('4 gates as an ISAC Gating-ML 2.0 file')
  const dl = page.waitForEvent('download')
  await dialog.getByTestId('gatingml-ok').click()
  const file = await dl
  expect(file.suggestedFilename()).toMatch(/_gates\.xml$/)
  const saved = await file.path()
  const xml = readFileSync(saved, 'utf8')
  expect(xml.match(/<gating:QuadrantGate /g)).toHaveLength(1)
  expect(xml.match(/<gating:Quadrant /g)).toHaveLength(4)
  expect(xml).toContain(
    '<fs:name ref="Q1_channel_A-_channel_B_pos">Q1: channel_A- , channel_B+</fs:name>',
  )
  await expect(page.getByText(/Saved .*_gates\.xml \(4 gates, Gating-ML 2\.0\)/)).toBeVisible()

  // the palette has it too
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').fill('Gating-ML')
  await expect(page.getByRole('option', { name: /Export gates as Gating-ML/ })).toBeVisible()
  await page.keyboard.press('Escape')

  // import the file again: every population has FlowJo's count
  await page.getByRole('button', { name: 'Workspace', exact: true }).click()
  await page.getByTestId('wsp-input').setInputFiles({
    name: file.suggestedFilename(),
    mimeType: 'application/xml',
    buffer: readFileSync(saved),
  })
  await expect(review).toBeVisible({ timeout: 30_000 })
  const dup = review.getByTestId('wsp-duplicates')
  if (await dup.isVisible()) await dup.getByRole('radio', { name: /^Keep both/ }).check()
  await review.getByRole('button', { name: /^Import into 1 sample/ }).click()
  const created = page
    .getByRole('region', { name: 'Gating-ML import summary' })
    .getByRole('table', { name: 'Created populations' })
  await expect(created).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('wsp-summary')).toContainText('4 gates created')
  for (const n of ['49,671', '50,596', '50,330', '49,403']) await expect(created).toContainText(n)
  expect(errors).toEqual([])
})
