import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

async function loadDemo(page: Page) {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const buffer = readFileSync(DEMO)
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles([{ name: 'demo_pbmc.fcs', mimeType: 'application/octet-stream', buffer }])
  await expect(page.getByText('demo_pbmc').first()).toBeVisible({ timeout: 30_000 })
}

async function openLayout(page: Page) {
  await page.getByRole('button', { name: 'Layout editor', exact: true }).click()
  await page.getByTestId('layout-create').click()
  await expect(page.getByTestId('layout-item-plot')).toBeVisible()
  await expect
    .poll(async () => (await pageSvg(page).innerHTML()).includes('FSC-A'), { timeout: 20_000 })
    .toBe(true)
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
  return readFileSync(await dl.path())
}

/** Pixel width of a base64 PNG (IHDR). */
const pngWidth = (b64: string) => Buffer.from(b64, 'base64').readUInt32BE(16)

test.describe('export quality', () => {
  test('PDF and SVG embed their fonts, rasters are at least 300 ppi', async ({ page }) => {
    test.setTimeout(120_000)
    await page.addInitScript(() => localStorage.setItem('fs.layout.pngArea', '"page"'))
    await loadDemo(page)
    await openLayout(page)

    // PDF: an embedded TrueType subset (FontFile2) with a ToUnicode map; no unembedded standard font.
    const pdf = (await download(page, 'export-pdf')).toString('latin1')
    expect(pdf).toContain('/FontFile2')
    expect(pdf).toContain('/ToUnicode')
    expect(pdf).not.toMatch(/\/BaseFont\s*\/Helvetica/)

    // SVG: the subset font as @font-face, text still text, the density raster >= 300 ppi.
    const svg = (await download(page, 'export-svg')).toString('utf8')
    expect(svg).toMatch(/@font-face\{font-family:FSSans;[^}]*data:font\/ttf;base64,/)
    expect(svg).toContain('>FSC-A</text>')
    const img = /<image [^>]*width="([\d.]+)"[^>]*xlink:href="data:image\/png;base64,([^"]+)"/.exec(
      svg,
    )
    expect(img).not.toBeNull()
    const ppi = pngWidth(img?.[2] ?? '') / (Number(img?.[1]) / 72)
    expect(ppi).toBeGreaterThanOrEqual(299)

    // PNG at the default 300 dpi: an A4 landscape page is 842 pt wide.
    const png = await download(page, 'export-png')
    expect(png.readUInt32BE(16)).toBe(Math.round((842 * 300) / 72))
    const phys = png.indexOf('pHYs')
    expect(Math.round(png.readUInt32BE(phys + 4) * 0.0254)).toBe(300)
  })

  test('histograms default to % of max with headroom: the peak stays below 95% of the frame', async ({
    page,
  }) => {
    await loadDemo(page)
    await openLayout(page)
    await page.getByTestId('layout-item-plot').first().click()
    await page
      .locator('.fs-lay-field', { hasText: 'Y axis' })
      .getByLabel('Parameter')
      .selectOption({ index: 0 })
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('% of max'), {
        timeout: 20_000,
      })
      .toBe(true)
    const html = await pageSvg(page).innerHTML()
    const frame =
      /<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" fill="#ffffff"/.exec(html)
    const d = /<path d="([^"]+)" fill="none" stroke="#111111" stroke-width="0.9"/.exec(html)?.[1]
    expect(frame && d).toBeTruthy()
    const top = Math.min(...[...(d ?? '').matchAll(/L[\d.]+ ([\d.]+)/g)].map((m) => Number(m[1])))
    const y = Number(frame?.[1])
    const h = Number(frame?.[2])
    const peak = (y + h - top) / h
    expect(peak).toBeLessThan(0.95)
    expect(peak).toBeGreaterThan(0.8)

    // Counts: the axis label follows.
    await page.getByLabel('Histogram y scale').selectOption('count')
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('>Count<'), { timeout: 20_000 })
      .toBe(true)
  })
})
