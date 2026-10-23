import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

/** Two conditions of three samples each; the event count differs a lot between conditions. */
const FILES: [string, string, number][] = [
  ['ctrl_1', 'Ctrl', 1000],
  ['ctrl_2', 'Ctrl', 1100],
  ['ctrl_3', 'Ctrl', 1050],
  ['drug_1', 'Drug', 2000],
  ['drug_2', 'Drug', 2200],
  ['drug_3', 'Drug', 2100],
]

async function boot(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function addFiles(page: Page) {
  await page.getByTestId('fcs-input').setInputFiles(
    FILES.map(([name, condition, n], k) => ({
      name: `${name}.fcs`,
      mimeType: 'application/octet-stream',
      buffer: buildFcs(
        [
          { name: 'FSC-A', values: noise(n, 100000, 20000, k + 1) },
          { name: 'CD3', values: noise(n, 5000, 1000, k + 11) },
        ],
        `${name}.fcs`,
        { Condition: condition },
      ),
    })),
  )
  await expect(page.getByRole('row', { name: /^Select drug_3/ })).toContainText('ready', {
    timeout: 60_000,
  })
}

async function openCharts(page: Page) {
  await page.getByRole('button', { name: 'Table editor', exact: true }).click()
  await page.getByRole('button', { name: 'New blank table' }).click()
  await page.getByRole('button', { name: 'Add column', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Untitled table' }).getByRole('row')).toHaveCount(
    7,
    {
      timeout: 30_000,
    },
  )
  await page.getByRole('tab', { name: 'Charts' }).click()
}

test.describe('charts6: statistics charts', () => {
  test('box chart by keyword, statistics bracket, SVG export, survives reload', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await boot(page)
    await addFiles(page)
    await openCharts(page)
    await page.getByRole('button', { name: 'New chart' }).first().click()
    await page.getByLabel('Group by').selectOption({ label: 'Keyword Condition' })
    const fig = page.getByTestId('chart-figure')
    await expect(fig.locator('[data-group]')).toHaveCount(2, { timeout: 30_000 })
    await expect(fig.locator('[data-point]')).toHaveCount(6)
    await expect(page.getByTestId('chart-bracket')).toHaveCount(0)

    // statistics: Welch t-test between the two conditions, bracket with a p value tooltip
    await page.getByLabel('Statistics', { exact: true }).check()
    const bracket = page.getByTestId('chart-bracket')
    await expect(bracket).toHaveCount(1)
    await expect(bracket).toHaveAttribute('data-stars', /^\*+$/)
    await expect(bracket.locator('title')).toContainText(/Ctrl vs Drug: Welch t-test.*p = /)
    const stats = page.getByTestId('chart-stats')
    await expect(stats.getByRole('row')).toHaveCount(3) // header + Welch + Mann-Whitney
    await expect(stats).toContainText('Mann-Whitney U (exact)')

    // the summary table is the chart's text alternative
    await expect(page.getByTestId('chart-summary')).toContainText('Ctrl')

    // export: SVG carries the bracket
    const dl = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Save SVG' }).click()
    const file = await (await dl).path()
    const svg = readFileSync(file, 'utf8')
    expect(svg).toContain('<svg')
    expect(svg).toContain('data-testid="chart-bracket"')
    expect(svg).toContain('Welch t-test')

    // reload: the chart (and its settings) come back
    await page.waitForTimeout(1500)
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Table editor', exact: true }).click()
    await page.getByRole('tab', { name: 'Charts' }).click()
    await expect(page.getByRole('option', { name: 'Chart 1' })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('chart-bracket')).toHaveCount(1, { timeout: 30_000 })
  })

  test('bar and violin kinds, log scale, a saved chart is listed in the palette', async ({
    page,
  }) => {
    test.setTimeout(180_000)
    await boot(page)
    await addFiles(page)
    await openCharts(page)
    await page.getByRole('button', { name: 'New chart' }).first().click()
    await page.getByLabel('Group by').selectOption({ label: 'Keyword Condition' })
    const fig = page.getByTestId('chart-figure')
    await page.getByLabel('Chart type').selectOption('bar')
    await expect(fig.locator('svg rect[fill-opacity="0.4"]')).toHaveCount(2)
    await page.getByLabel('Chart type').selectOption('violin')
    // three samples per group are too few for a density: each group is drawn as a box (n >= 4 for a violin)
    await expect(fig.locator('svg polygon')).toHaveCount(0)
    await expect(fig.getByTestId('chart-figure-note')).toContainText(
      'Violin needs n ≥ 4: Ctrl, Drug drawn as a box',
    )
    await page.getByLabel('Log scale').check()
    await expect(fig.locator('svg')).toContainText('10')
    await page.getByLabel('Chart name').fill('Counts by condition')
    await page.getByLabel('Chart name').press('Enter')
    await page.keyboard.press('ControlOrMeta+k')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await palette.getByRole('combobox').fill('Open chart')
    await expect(
      palette.getByRole('option', { name: /Open chart: Counts by condition/ }),
    ).toBeVisible()
  })
})
