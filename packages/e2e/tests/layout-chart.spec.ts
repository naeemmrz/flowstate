import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

test.use({ viewport: { width: 1280, height: 720 } })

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

async function makeChart(page: Page) {
  await page.getByRole('button', { name: 'Table editor', exact: true }).click()
  await page.getByRole('button', { name: 'New blank table' }).click()
  await page.getByRole('button', { name: 'Add column', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Untitled table' }).getByRole('row')).toHaveCount(
    7,
    { timeout: 30_000 },
  )
  await page.getByRole('tab', { name: 'Charts' }).click()
  await page.getByRole('button', { name: 'New chart' }).first().click()
  await page.getByLabel('Group by').selectOption({ label: 'Keyword Condition' })
  await expect(page.getByTestId('chart-figure').locator('[data-group]')).toHaveCount(2, {
    timeout: 30_000,
  })
}

const pageSvg = (page: Page) => page.getByTestId('layout-page').locator('svg').first()

async function download(page: Page, id: string) {
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.getByTestId('layout-export').click()
      await page.getByTestId(id).click()
    })(),
  ])
  return readFileSync(await dl.path(), 'utf8')
}

test.describe('layout: chart items', () => {
  test('add a saved chart to a page, inspector, undo, export, reload, deleted chart', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await boot(page)
    await addFiles(page)

    // no charts yet: the Chart entry is disabled with a hint
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await page.getByTestId('layout-create').click()
    await expect(page.getByTestId('layout-item-plot')).toBeVisible()
    const add = page.getByTestId('layout-add-chart')
    await expect(add).toBeDisabled()
    await expect(add).toHaveAttribute('title', /No charts yet/)

    await makeChart(page)
    await page.getByLabel('Chart name').fill('Cells by condition')
    await page.getByLabel('Chart name').press('Enter')

    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await expect(add).toBeEnabled()
    await add.selectOption({ label: 'Cells by condition' })
    const item = page.getByTestId('layout-item-chart')
    await expect(item).toHaveCount(1)
    // drawn with the chart renderer: one group per condition, the chart name as title
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).split('data-group=').length - 1, {
        timeout: 30_000,
      })
      .toBe(2)
    expect(await pageSvg(page).innerHTML()).toMatch(/font-weight="bold"[^>]*>Cells by condition</)
    await page.screenshot({ path: '../../demo/out/shots/o6/layout-chart.png' })

    // inspector: chart picker, title toggle
    await expect(page.getByTestId('layout-chart-pick')).toHaveValue(/.+/)
    await page.getByTestId('layout-chart-title').uncheck()
    await expect
      .poll(
        async () =>
          /font-weight="bold"[^>]*>Cells by condition</.test(await pageSvg(page).innerHTML()),
        {
          timeout: 20_000,
        },
      )
      .toBe(false)
    await page.getByTestId('layout-chart-title').check()

    // undo / redo of the add
    await page.getByTestId('layout-page').click({ position: { x: 3, y: 3 } })
    await page.keyboard.press('ControlOrMeta+z')
    await page.keyboard.press('ControlOrMeta+z')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(item).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(item).toHaveCount(1)

    // export: the chart is in the SVG file
    const svg = await download(page, 'export-svg')
    expect(svg).toContain('data-group="Ctrl"')
    expect(svg).toContain('data-group="Drug"')
    expect(svg).not.toContain('NaN')

    // save and reload
    await page.waitForTimeout(1500)
    await page.reload()
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await expect(page.getByTestId('layout-item-chart')).toHaveCount(1, { timeout: 30_000 })
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).split('data-group=').length - 1, {
        timeout: 60_000,
      })
      .toBe(2)

    // delete the chart: the item stays as a placeholder, exports skip it
    await page.getByRole('button', { name: 'Table editor', exact: true }).click()
    await page.getByRole('tab', { name: 'Charts' }).click()
    await page.getByRole('button', { name: 'Delete chart' }).click()
    await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
    await expect(page.getByTestId('layout-item-chart')).toHaveCount(1)
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('Chart was deleted'), {
        timeout: 20_000,
      })
      .toBe(true)
    await page.getByTestId('layout-item-chart').click()
    await expect(page.getByTestId('layout-chart-pick')).toContainText('deleted')
    await page.screenshot({ path: '../../demo/out/shots/o6/layout-chart-deleted.png' })
    const after = await download(page, 'export-svg')
    expect(after).not.toContain('data-group=')
    expect(after).toContain('data-fs-missing="Chart was deleted"')
    expect(errors).toEqual([])
  })
})
