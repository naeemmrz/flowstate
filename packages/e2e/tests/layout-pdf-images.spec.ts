import { readFileSync } from 'node:fs'
import { constants, inflateSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { buildFcs, noise } from './fcsBuild'

/** The page content streams of a PDF, inflated. */
function contentStreams(pdf: Buffer): string[] {
  const s = pdf.toString('latin1')
  const out: string[] = []
  const re = /stream\r?\n/g
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const start = m.index + m[0].length
    const end = s.indexOf('endstream', start)
    if (end < 0) break
    const dict = s.slice(s.lastIndexOf(' obj', m.index), m.index)
    let data = pdf.subarray(start, end)
    if (dict.includes('FlateDecode'))
      try {
        data = inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH })
      } catch {
        data = Buffer.alloc(0)
      }
    if (!dict.includes('/Subtype /Image')) out.push(data.toString('latin1'))
    re.lastIndex = end + 'endstream'.length
  }
  return out
}

test.describe('Layout PDF: each plot keeps its own image', () => {
  test('every plot on a page of several samples gets its own image', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, {
      timeout: 30_000,
    })
    // jsPDF names an image by a hash of only the first half of its bytes, so plots whose upper
    // halves match (empty when the events sit low, or the same sample twice) shared one image and
    // a figure could show one sample's events in another sample's plot.
    await page.getByTestId('fcs-input').setInputFiles(
      ['ta', 'tb', 'tc'].map((name, k) => ({
        name: `${name}.fcs`,
        mimeType: 'application/octet-stream',
        buffer: buildFcs(
          [
            { name: 'FSC-A', values: noise(4000, 60000 + 40000 * k, 15000, k + 1) },
            { name: 'SSC-A', values: noise(4000, 40000, 10000, k + 11) },
          ],
          `${name}.fcs`,
        ),
      })),
    )
    await expect(page.getByRole('row', { name: /^Select tc/ })).toContainText('ready', {
      timeout: 60_000,
    })
    await page.getByRole('button', { name: 'Layout', exact: true }).click()
    await page.getByTestId('layout-create').click()
    const plots = page.getByTestId('layout-item-plot')
    await expect(plots).toHaveCount(1)
    await page
      .getByTestId('layout-across-samples')
      .getByRole('button', { name: 'All', exact: true })
      .click()
    await page.getByTestId('layout-pop').first().click()
    await expect(plots).toHaveCount(4)

    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      (async () => {
        await page.getByTestId('layout-export').click()
        await page.getByTestId('export-pdf').click()
      })(),
    ])
    const pdf = readFileSync((await dl.path()) as string)
    const drawn = contentStreams(pdf).flatMap((t) =>
      [...t.matchAll(/\/(I\w*) Do/g)].map((m) => m[1]),
    )
    // the page's first plot and the new plot of the same sample look alike: still two images
    expect(drawn.length).toBeGreaterThanOrEqual(4)
    expect(new Set(drawn).size).toBe(drawn.length)
  })
})
