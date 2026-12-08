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

async function openLayout(page: Page) {
  await page.getByRole('button', { name: 'Layout', exact: true }).click()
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

  test('one-page exports take seconds, not a wait', async ({ page }) => {
    test.setTimeout(120_000)
    await loadDemo(page, ['s1.fcs', 's2.fcs', 's3.fcs'])
    await openLayout(page)
    const timed = async (id: string) => {
      const t0 = Date.now()
      const bytes = await download(page, id)
      const ms = Date.now() - t0
      await expect(page.getByTestId('layout-export-status')).toContainText('Export finished')
      return { bytes, ms }
    }
    const svg = await timed('export-svg')
    expect(svg.bytes.toString('utf8')).toContain('>FSC-A</text>')
    // physical units: an A4 landscape page opens as 842 x 595 pt, text at its point size
    expect(svg.bytes.toString('utf8')).toMatch(
      /<svg[^>]* width="84[12][.\d]*pt" height="595[.\d]*pt" viewBox="0 0 84[12][.\d]* 595[.\d]*"/,
    )
    expect(svg.ms).toBeLessThan(5000)
    expect((await timed('export-png')).ms).toBeLessThan(5000)
    expect((await timed('export-pdf')).ms).toBeLessThan(5000)
    // a page with nothing missing has no problem list (nothing to wait for)
    await expect(page.getByTestId('layout-export-problems')).toHaveCount(0)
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

  test('a long gate name on a layout page stops short of the gate beside it', async ({ page }) => {
    test.setTimeout(120_000)
    await loadDemo(page)
    await page.getByRole('button', { name: 'Gating', exact: true }).click()
    const hit = page.getByTestId('gate-hitarea').first()
    await expect(hit).toBeVisible({ timeout: 30_000 })
    const b = await hit.boundingBox()
    if (!b) throw new Error('no plot')
    const long = 'CD3+ CD4+ helper T cells activated memory subset'
    // a gate beside it, drawn first (alone on the plot the name would show whole)
    await page.getByTestId('tool-rect').click()
    await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width * 0.65, b.y + b.height * 0.6, { steps: 6 })
    await page.mouse.up()
    await page.getByLabel('Gate name').fill('Next')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('tree-Next')).toBeVisible()
    await page.getByTestId('tool-rect').click()
    await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.3)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.6, { steps: 6 })
    await page.mouse.up()
    await page.getByLabel('Gate name').fill(long)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId(`tree-${long}`)).toBeVisible()
    await openLayout(page)
    // shortened on one line, or whole above its percentage: never whole on one line into "Next"
    await expect
      .poll(async () => (await pageSvg(page).innerHTML()).includes('Next'), { timeout: 20_000 })
      .toBe(true)
    const html = await pageSvg(page).innerHTML()
    // (the tooltip keeps the whole name)
    expect(html.replace(/<title>[^<]*<\/title>/g, '')).not.toMatch(/memory subset\s+[\d.]+%/)
    await page.screenshot({ path: '../../demo/beta/fix17/labels17/layout-label.png' })
  })
})
