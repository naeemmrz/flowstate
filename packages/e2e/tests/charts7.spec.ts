import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

/** Four donors under two conditions; the event count (the charted statistic) differs by condition. */
const BASE: [string, string, string, number][] = [
  ['ctrl_d1', 'Ctrl', 'D1', 1000],
  ['ctrl_d2', 'Ctrl', 'D2', 1100],
  ['ctrl_d3', 'Ctrl', 'D3', 1050],
  ['ctrl_d4', 'Ctrl', 'D4', 1200],
  ['stim_d1', 'Stim', 'D1', 2000],
  ['stim_d2', 'Stim', 'D2', 2300],
  ['stim_d3', 'Stim', 'D3', 2150],
  ['stim_d4', 'Stim', 'D4', 2500],
]
/** A second Stim sample of donor D1 and a Stim sample of a donor without a Ctrl: not one-to-one. */
const EXTRA: [string, string, string, number][] = [
  ['stim_d1b', 'Stim', 'D1', 2100],
  ['stim_d5', 'Stim', 'D5', 2200],
]

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function addFiles(page: Page, files: [string, string, string, number][]) {
  await page.getByTestId('fcs-input').setInputFiles(
    files.map(([name, condition, donor, n], k) => ({
      name: `${name}.fcs`,
      mimeType: 'application/octet-stream',
      buffer: buildFcs(
        [
          { name: 'FSC-A', values: noise(n, 100000, 20000, k + 1) },
          { name: 'CD3', values: noise(n, 5000, 1000, k + 11) },
        ],
        `${name}.fcs`,
        { Condition: condition, Donor: donor },
      ),
    })),
  )
  const last = files[files.length - 1]?.[0] as string
  await expect(page.getByRole('row', { name: new RegExp(`^Select ${last}`) })).toContainText(
    'ready',
    { timeout: 60_000 },
  )
}

async function openChart(page: Page, rows: number, groups = 2) {
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page.getByRole('button', { name: 'New blank table' }).click()
  await page.getByRole('button', { name: 'Add column', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Untitled table' }).getByRole('row')).toHaveCount(
    rows + 1,
    { timeout: 30_000 },
  )
  await page.getByRole('tab', { name: 'Charts' }).click()
  await page.getByRole('button', { name: 'New chart' }).first().click()
  await page.getByLabel('Group by').selectOption({ label: 'Keyword Condition' })
  await expect(page.getByTestId('chart-figure').locator('[data-group]')).toHaveCount(groups, {
    timeout: 30_000,
  })
}

async function saveSvg(page: Page): Promise<string> {
  const dl = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save SVG' }).click()
  return readFileSync(await (await dl).path(), 'utf8')
}

const openFigure = async (page: Page) => {
  const fig = page.getByRole('group', { name: 'Figure settings' })
  if (!(await fig.getByLabel('Figure size').isVisible()))
    await fig.getByRole('button', { name: 'Figure', exact: true }).click()
}

test.describe('charts7: figure quality and statistics traps', () => {
  test('a pair key that is not one-to-one is refused, listed, and can be averaged', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await boot(page)
    await addFiles(page, [...BASE, ...EXTRA])
    await openChart(page, BASE.length + EXTRA.length)
    await page.getByLabel('Statistics', { exact: true }).check()
    await expect(page.getByTestId('chart-bracket')).toHaveCount(1)

    await page.getByLabel('Pair samples by').selectOption({ label: 'Paired by: Donor' })
    const err = page.getByTestId('chart-pairing-error')
    await expect(err).toContainText('Pairing by Donor is not one-to-one')
    await expect(err).toContainText('D1 has 2 Stim samples')
    await expect(err).toContainText('D5 has no Ctrl')
    // no paired test, no bracket; the figure says so too
    await expect(page.getByTestId('chart-bracket')).toHaveCount(0)
    await expect(page.getByTestId('chart-stats')).toHaveCount(0)
    await expect(
      page.getByTestId('chart-figure').getByTestId('chart-pair-error').first(),
    ).toBeVisible()
    // the samples that did not enter a test are listed
    const dropped = page.getByTestId('chart-dropped')
    for (const s of ['stim_d1', 'stim_d1b', 'stim_d5']) await expect(dropped).toContainText(s)

    // explicit option: average replicates per key, n = number of keys
    await page.getByLabel('Average replicates per key').check()
    await expect(page.getByTestId('chart-pairing-error')).toHaveCount(0)
    await expect(page.getByTestId('chart-bracket')).toHaveCount(1)
    const stats = page.getByTestId('chart-stats')
    await expect(stats).toContainText('Paired t-test (two-sided), on means')
    await expect(stats.getByRole('row').nth(1).getByRole('cell').nth(2)).toHaveText('4')
    await expect(page.getByTestId('chart-stats-notes')).toContainText(
      'Replicates averaged per Donor: n = 4 keys',
    )
    expect(errors).toEqual([])
  })

  test('the exported figure has a fixed size and is the same in any window', async ({ page }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width: 1920, height: 1080 })
    await boot(page)
    await addFiles(page, BASE)
    await openChart(page, BASE.length)
    await page.getByLabel('Statistics', { exact: true }).check()
    const big = await saveSvg(page)
    expect(big).toContain('width="90mm" height="60mm"')
    expect(big).toContain('viewBox="0 0 255.12 170.08"')

    await page.setViewportSize({ width: 1280, height: 720 })
    const small = await saveSvg(page)
    expect(small).toBe(big)

    // the PNG records its resolution (pHYs), so it imports at 90 mm, not at 72 dpi
    const pngDl = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Save PNG' }).click()
    const png = readFileSync(await (await pngDl).path())
    expect(png.readUInt32BE(16)).toBe(Math.round((255.12 * 300) / 72))
    const phys = png.indexOf('pHYs')
    expect(phys).toBeGreaterThan(0)
    expect(Math.round(png.readUInt32BE(phys + 4) * 0.0254)).toBe(300)

    // visiting the layout editor and coming back changes nothing either
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByRole('button', { name: 'Tables', exact: true }).click()
    await page.getByRole('tab', { name: 'Charts' }).click()
    await expect(page.getByTestId('chart-figure')).toBeVisible()
    expect(await saveSvg(page)).toBe(big)

    // the size is the chart's: double column, bigger text
    await openFigure(page)
    await page.getByLabel('Figure size').selectOption('double')
    await page.getByLabel('Font pt').fill('10')
    await page.getByLabel('Font pt').press('Enter')
    const wide = await saveSvg(page)
    expect(wide).toContain('width="180mm" height="70mm"')
    expect(wide).toContain('font-size="10"')
    await page.setViewportSize({ width: 1920, height: 1080 })
    expect(await saveSvg(page)).toBe(wide)
  })

  test('brackets can show the numeric p, hide ns, and 1280 x 720 leaves room for the chart', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width: 1280, height: 720 })
    await boot(page)
    await addFiles(page, BASE)
    await openChart(page, BASE.length)
    await page.getByLabel('Statistics', { exact: true }).check()
    const bracket = page.getByTestId('chart-bracket')
    await expect(bracket).toHaveCount(1)
    await expect(bracket.locator('text')).toHaveText(/^\*+$/)

    await openFigure(page)
    await page.getByLabel('Bracket text').selectOption('p')
    await expect(bracket.locator('text')).toHaveText(/^p [=<] [0-9.]+$/)
    await page.getByLabel('Bracket text').selectOption('both')
    await expect(bracket.locator('text')).toHaveText(/^\*+ p [=<] [0-9.]+$/)

    // 1280 x 720: settings in two rows at most (the Figure section is folded), chart >= 420 px
    await page
      .getByRole('group', { name: 'Figure settings' })
      .getByRole('button', { name: 'Figure' })
      .click()
    await page.screenshot({ path: '../../demo/out/shots/h7/charts-1280.png' })
    const fig = page.getByTestId('chart-figure')
    const box = await fig.boundingBox()
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(420)
    const tb = await page.getByRole('toolbar', { name: 'Chart settings' }).boundingBox()
    expect(tb?.height ?? 999).toBeLessThan(120)
  })

  test('the paired kind joins the dots of a donor and runs the paired test', async ({ page }) => {
    test.setTimeout(240_000)
    await boot(page)
    await addFiles(page, BASE)
    await openChart(page, BASE.length)
    await page.getByLabel('Chart type').selectOption('paired')
    // the donor keyword is picked for the pairing
    await expect(page.getByLabel('Pair samples by')).toHaveValue('kw:Donor')
    const fig = page.getByTestId('chart-figure')
    await expect(fig.locator('[data-pair-line]')).toHaveCount(4)
    await expect(fig.locator('[data-point]')).toHaveCount(8)
    await expect(page.getByTestId('chart-stats')).toContainText('Paired t-test (two-sided)')
    await expect(page.getByTestId('chart-bracket')).toHaveCount(1)
    // the statistics table: df, CI of the difference, effect size
    const cells = page.getByTestId('chart-stats').getByRole('row').nth(1).getByRole('cell')
    await expect(cells.nth(6)).toHaveText('3') // df
    await expect(cells.nth(10)).toContainText(' to ') // 95 % CI
    await expect(cells.nth(11)).toContainText('g = ')
    await page.screenshot({ path: '../../demo/out/shots/h7/charts-paired.png' })
  })

  test('Escape closes the popovers, one at a time, and the y label is editable', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    await boot(page)
    await addFiles(page, BASE)
    await openChart(page, BASE.length)
    const cols = page.getByRole('button', { name: /^Columns/ })
    const order = page.getByText('Group order', { exact: true })
    await cols.click()
    await expect(page.getByRole('group', { name: 'Columns to chart' })).toBeVisible()
    await order.click()
    // only one is open
    await expect(page.locator('fieldset.fsx-chart-colpop')).toHaveCount(1)
    await expect(page.getByTestId('group-order')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('fieldset.fsx-chart-colpop')).toHaveCount(0)

    const y = page.getByLabel('Y label')
    await expect(y).toHaveAttribute('placeholder', /Events|\(.+\)|FI of/)
    await y.fill('Events (count)')
    await y.press('Enter')
    await expect(page.getByTestId('chart-figure').getByTestId('chart-ylabel')).toContainText(
      'Events (count)',
    )
  })

  test('three conditions: Tukey, Dunnett against a control, repeated-measures ANOVA when paired', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const three: [string, string, string, number][] = ['Ctrl', 'Mid', 'Stim'].flatMap((c, ci) =>
      ['D1', 'D2', 'D3', 'D4'].map((d, di): [string, string, string, number] => [
        `${c.toLowerCase()}_${d.toLowerCase()}`,
        c,
        d,
        1000 + ci * 500 + di * 60 + ((di * 37 + ci * 11) % 50),
      ]),
    )
    await boot(page)
    await addFiles(page, three)
    await page.getByRole('button', { name: 'Tables', exact: true }).click()
    await page.getByRole('button', { name: 'New blank table' }).click()
    await page.getByRole('button', { name: 'Add column', exact: true }).click()
    await expect(page.getByRole('table', { name: 'Untitled table' }).getByRole('row')).toHaveCount(
      13,
      { timeout: 30_000 },
    )
    await page.getByRole('tab', { name: 'Charts' }).click()
    await page.getByRole('button', { name: 'New chart' }).first().click()
    await page.getByLabel('Group by').selectOption({ label: 'Keyword Condition' })
    await page.getByLabel('Statistics', { exact: true }).check()
    const fig = page.getByTestId('chart-figure')
    await expect(fig.locator('[data-group]')).toHaveCount(3, { timeout: 30_000 })
    const stats = page.getByTestId('chart-stats')
    await expect(page.getByTestId('chart-omnibus')).toContainText('One-way ANOVA')

    await page.getByLabel('Multiple comparisons').selectOption('tukey')
    await expect(fig.getByTestId('chart-bracket')).toHaveCount(3)
    await expect(stats).toContainText('Tukey HSD')
    await page.getByLabel('Multiple comparisons').selectOption('dunnett')
    await expect(page.getByLabel('Control group')).toHaveValue('Ctrl')
    await expect(fig.getByTestId('chart-bracket')).toHaveCount(2)
    await expect(stats).toContainText('Dunnett')
    await expect(stats).not.toContainText('Mid vs Stim')
    await page.getByLabel('Control group').selectOption('Stim')
    await expect(stats).toContainText('Stim vs Ctrl')
    await page.screenshot({ path: '../../demo/out/shots/h7/charts-dunnett.png' })

    // paired by donor: repeated-measures ANOVA, Tukey and Dunnett are not offered
    await page.getByLabel('Pair samples by').selectOption({ label: 'Paired by: Donor' })
    await expect(stats).toContainText('Repeated-measures ANOVA (Greenhouse-Geisser)')
    await expect(stats).toContainText('Paired t-test (two-sided)')
    await expect(page.getByTestId('chart-pairing-error')).toHaveCount(0)
    await expect(fig.locator('[data-point]')).toHaveCount(12)
    await page.getByLabel('Chart type').selectOption('paired')
    await expect(fig.locator('[data-pair-line]')).toHaveCount(8)
    await page.screenshot({ path: '../../demo/out/shots/h7/charts-paired3.png' })
    await page.getByLabel('Test').selectOption('nonparametric')
    await expect(stats).toContainText('Friedman')
  })

  test('two-way ANOVA with a second keyword, Sidak, Shapiro-Wilk and the SVG file options', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    // Condition x Sex, 3 replicates per cell; the event count is the charted value
    const cells: [string, string, number[]][] = [
      ['Ctrl', 'M', [1000, 1040, 980]],
      ['Ctrl', 'F', [1300, 1350, 1280]],
      ['Stim', 'M', [2000, 2090, 1950]],
      ['Stim', 'F', [2600, 2500, 2680]],
    ]
    const files = cells.flatMap(([c, sx, ns]) =>
      ns.map((n, i): [string, string, string, number] => [
        `${c}_${sx}${i}`.toLowerCase(),
        c,
        sx,
        n,
      ]),
    )
    await boot(page)
    await page.getByTestId('fcs-input').setInputFiles(
      files.map(([name, condition, sex, n], k) => ({
        name: `${name}.fcs`,
        mimeType: 'application/octet-stream',
        buffer: buildFcs(
          [
            { name: 'FSC-A', values: noise(n, 100000, 20000, k + 1) },
            { name: 'CD3', values: noise(n, 5000, 1000, k + 11) },
          ],
          `${name}.fcs`,
          { Condition: condition, Sex: sex },
        ),
      })),
    )
    await expect(page.getByRole('row', { name: /^Select stim_f2/ })).toContainText('ready', {
      timeout: 60_000,
    })
    await openChart(page, files.length)
    await page.getByLabel('Statistics', { exact: true }).check()
    await page.getByLabel('Pair samples by').selectOption({ label: 'Two-way with Sex' })
    const stats = page.getByTestId('chart-stats')
    await expect(stats).toContainText('Two-way ANOVA (type II)')
    await expect(stats).toContainText('Condition x Sex interaction')
    const row = (name: string) =>
      stats.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) })
    // balanced 2 x 2, r = 3: the textbook sums of squares (the event count is the value)
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
    const all = cells.flatMap(([, , v]) => v)
    const grand = mean(all)
    const cm = (c: string) => mean(cells.filter((x) => x[0] === c).flatMap((x) => x[2]))
    const sm = (g: string) => mean(cells.filter((x) => x[1] === g).flatMap((x) => x[2]))
    const ssA = 6 * ['Ctrl', 'Stim'].reduce((a, c) => a + (cm(c) - grand) ** 2, 0)
    const ssB = 6 * ['M', 'F'].reduce((a, g) => a + (sm(g) - grand) ** 2, 0)
    const ssCells = cells.reduce((a, [, , v]) => a + 3 * (mean(v) - grand) ** 2, 0)
    const sse = cells.reduce((a, [, , v]) => a + v.reduce((q, x) => q + (x - mean(v)) ** 2, 0), 0)
    const mse = sse / 8
    const fA = ssA / mse
    const fAB = (ssCells - ssA - ssB) / mse
    const fOf = async (name: string) => Number(await row(name).getByRole('cell').nth(5).innerText())
    expect(Math.abs((await fOf('Condition')) / fA - 1)).toBeLessThan(1e-3)
    expect(Math.abs((await fOf('Condition x Sex interaction')) / fAB - 1)).toBeLessThan(1e-3)
    await expect(row('Sex').getByRole('cell').nth(6)).toHaveText('1, 8')
    await expect(row('Sex').getByRole('cell').nth(11)).toContainText('\u03b7p\u00b2 = ')
    // Sidak is offered next to the other adjustments (three groups needed: not here)
    // Shapiro-Wilk per group in the summary
    await expect(page.getByTestId('chart-summary')).toContainText('Shapiro-Wilk p')

    // SVG file options: font embedded and white paper by default, both can be switched off
    const dflt = await saveSvg(page)
    expect(dflt).toContain('@font-face')
    expect(dflt).toMatch(/<rect width="[\d.]+" height="[\d.]+" fill="#ffffff"\/>/)
    await openFigure(page)
    await page.getByLabel('Embed font (SVG)').uncheck()
    const plain = await saveSvg(page)
    expect(plain).not.toContain('@font-face')
    expect(plain).toMatch(/<rect width="[\d.]+" height="[\d.]+" fill="#ffffff"\/>/)
    await page.getByLabel('Transparent background (SVG)').check()
    const clear = await saveSvg(page)
    expect(clear).not.toMatch(/<rect width="[\d.]+" height="[\d.]+" fill="#ffffff"\/>/)
    expect(clear).toContain('<text')
    // the preview keeps its paper
    await expect(page.getByTestId('chart-figure').locator('svg > rect').first()).toBeAttached()
  })

  test('Sidak and Tukey/Dunnett intervals on three conditions', async ({ page }) => {
    test.setTimeout(240_000)
    const three: [string, string, string, number][] = ['Ctrl', 'Mid', 'Stim'].flatMap((c, ci) =>
      ['D1', 'D2', 'D3', 'D4'].map((d, di): [string, string, string, number] => [
        `${c.toLowerCase()}_${d.toLowerCase()}`,
        c,
        d,
        1000 + ci * 500 + di * 60 + ((di * 37 + ci * 11) % 50),
      ]),
    )
    await boot(page)
    await addFiles(page, three)
    await openChart(page, three.length, 3)
    await page.getByLabel('Statistics', { exact: true }).check()
    await expect(page.getByTestId('chart-omnibus')).toContainText('One-way ANOVA')
    const stats = page.getByTestId('chart-stats')
    await page.getByLabel('Multiple comparisons').selectOption('sidak')
    // the adjustment is named in the row's tooltip
    await expect(stats.getByRole('row').nth(2)).toHaveAttribute('title', /\u0160id\u00e1k/)
    await page.getByLabel('Multiple comparisons').selectOption('tukey')
    const tukey = stats.getByRole('row').filter({ hasText: 'Tukey HSD' })
    await expect(tukey).toHaveCount(3)
    for (const r of await tukey.all())
      await expect(r.getByRole('cell').nth(10)).toContainText(' to ')
    await page.getByLabel('Multiple comparisons').selectOption('dunnett')
    const dun = stats.getByRole('row').filter({ hasText: 'Dunnett' })
    await expect(dun).toHaveCount(2)
    for (const r of await dun.all()) await expect(r.getByRole('cell').nth(10)).toContainText(' to ')
  })
})

test('Group by lists tags and the useful keywords; system keywords wait under All keywords…', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await boot(page)
  const sample = (n: string) =>
    new URL(`../../../apps/web/public/samples/${n}`, import.meta.url).pathname
  await page
    .getByTestId('fcs-input')
    .setInputFiles(['demo_pbmc.fcs', 'test_comp_example.fcs', 'fortessa_fcs30.fcs'].map(sample))
  await expect(page.getByRole('row', { name: /^Select fortessa_fcs30/ })).toContainText('ready', {
    timeout: 60_000,
  })
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page.getByRole('button', { name: 'New blank table' }).click()
  await page.getByRole('button', { name: 'Add column', exact: true }).click()
  await page.getByRole('tab', { name: 'Charts' }).click()
  await page.getByRole('button', { name: 'New chart' }).first().click()
  const groupBy = page.getByLabel('Group by')
  const labels = (await groupBy.locator('option').allTextContents()).map((t) => t.trim())
  expect(labels[0]).toBe('No grouping (all samples)')
  expect(labels).toContain('Keyword $DATE')
  expect(labels).toContain('Keyword TUBE NAME')
  for (const sys of ['Keyword $FIL', 'Keyword $BEGINDATA', 'Keyword $P1B', 'Keyword GUID'])
    expect(labels).not.toContain(sys)
  expect(labels.length).toBeLessThan(25)
  expect(labels.at(-1)).toBe('All keywords…')
  // the last entry opens the searchable list of every keyword; picking one groups by it
  await groupBy.selectOption({ label: 'All keywords…' })
  const all = page.getByTestId('all-keywords')
  await expect(all).toBeVisible()
  await all.getByLabel('Search keywords').fill('$FIL')
  await all.getByRole('button', { name: '$FIL', exact: true }).click()
  await expect(groupBy.locator('option:checked')).toHaveText('Keyword $FIL')
  await page.screenshot({ path: '../../demo/beta/fix17/layout17/group-by.png' })
})
