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

async function makeCharts(page: Page, n: number) {
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await page.getByRole('button', { name: 'New blank table' }).click()
  await page.getByRole('button', { name: 'Add column', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Untitled table' }).getByRole('row')).toHaveCount(
    7,
    { timeout: 30_000 },
  )
  await page.getByRole('tab', { name: 'Charts' }).click()
  for (let i = 0; i < n; i++) {
    await page.getByRole('button', { name: 'New chart' }).first().click()
    await page.getByLabel('Group by').selectOption({ label: 'Keyword Condition' })
    await expect(page.getByTestId('chart-figure').locator('[data-group]')).toHaveCount(2, {
      timeout: 30_000,
    })
    await page.getByLabel('Chart name').fill(`Chart ${i + 1}`)
    await page.getByLabel('Chart name').press('Enter')
  }
}

const geom = async (page: Page) => {
  const out: number[] = []
  for (const k of ['X', 'Y', 'W', 'H'])
    out.push(Number(await page.getByLabel(k, { exact: true }).inputValue()))
  return out
}

async function typeBox(page: Page, order: string[], v: Record<string, number>) {
  for (const k of order) {
    const f = page.getByLabel(k, { exact: true })
    await f.click()
    await f.press('Control+a')
    await f.pressSequentially(String(v[k]))
  }
}

test.describe('layout and chart text, round 10', () => {
  test('an item keeps the typed geometry in any field order and when items are added', async ({
    page,
  }) => {
    test.setTimeout(240_000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await boot(page)
    await addFiles(page)
    await makeCharts(page, 3)
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    const plot = page.getByTestId('layout-item-plot')
    await expect(plot).toHaveCount(1)
    await plot.click()

    const want = { X: 36, Y: 90, W: 250, H: 250 }
    await typeBox(page, ['X', 'Y', 'W', 'H'], want)
    await page.getByLabel('H', { exact: true }).blur()
    expect(await geom(page)).toEqual([36, 90, 250, 250])
    await typeBox(page, ['W', 'H', 'X', 'Y'], { X: 60, Y: 120, W: 200, H: 180 })
    await page.getByLabel('Y', { exact: true }).blur()
    expect(await geom(page)).toEqual([60, 120, 200, 180])
    await typeBox(page, ['X', 'Y', 'W', 'H'], want)
    await page.getByLabel('H', { exact: true }).blur()

    // charts added one after the other never move or resize it
    const add = page.getByTestId('layout-add-chart')
    for (const name of ['Chart 1', 'Chart 2', 'Chart 3']) {
      await add.selectOption({ label: name })
      await page.waitForTimeout(200)
    }
    await expect(page.getByTestId('layout-item-chart')).toHaveCount(3)
    for (let i = 0; i < 3; i++) await page.getByTestId('layout-add-plot').click()
    await expect(plot).toHaveCount(4)
    // the first plot is still where it was typed (other items may lie on top of it: measure it)
    const zoom = Number(await page.getByTestId('layout-scroll').getAttribute('data-zoom'))
    const pb = await page.getByTestId('layout-page').boundingBox()
    const ib = await plot.first().boundingBox()
    if (!pb || !ib) throw new Error('no boxes')
    const got = [ib.x - pb.x, ib.y - pb.y, ib.width, ib.height].map((v) => Math.round(v / zoom))
    expect(got).toEqual([36, 90, 250, 250])
    await page.screenshot({ path: '../../demo/out/shots/r10/layout-geometry.png' })
    expect(errors).toEqual([])
  })

  test('a custom y label shows in the preview as it is typed', async ({ page }) => {
    test.setTimeout(240_000)
    await boot(page)
    await addFiles(page)
    await makeCharts(page, 1)
    const y = page.getByLabel('Y label')
    await y.click()
    await y.pressSequentially('Typed label here')
    // not blurred yet: the figure already follows
    await expect(page.getByTestId('chart-figure').getByTestId('chart-ylabel')).toContainText(
      'Typed label here',
      { timeout: 5000 },
    )
    const text = await page.getByTestId('chart-figure').getByTestId('chart-ylabel').innerHTML()
    expect(text).toContain('Typed label here')
    await page.screenshot({ path: '../../demo/out/shots/r10/chart-ylabel.png' })
  })
})
