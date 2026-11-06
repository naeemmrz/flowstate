import { expect, test } from '@playwright/test'

// Needs the tutorial data staged by scripts/stage-samples.sh; skipped on a build without it.
test('differential state finds the B-cell response to BCR-XL in the CyTOF sample data', async ({
  page,
  request,
}) => {
  const m = await request.get('/samples/tutorials.json')
  test.skip(!m.ok() || (m.headers()['content-type'] ?? '').includes('html'), 'data not staged')
  test.setTimeout(400_000)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.addInitScript(() => localStorage.removeItem('flowstate.samples'))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('load-samples').click()
  await expect(page.locator('.fsx-ws-count')).toHaveText('19 samples', { timeout: 200_000 })
  // work on the CyTOF group
  await page
    .getByRole('row', { name: /PBMC8_30min_patient1_BCR-XL/ })
    .first()
    .click()
  await page.getByRole('button', { name: 'Analysis', exact: true }).click()
  await page.getByRole('button', { name: /^FlowSOM/ }).click()
  const form = page.getByRole('form').first()
  const lineage = ['CD3', 'CD45', 'CD4', 'CD20', 'CD33', 'CD123', 'CD14', 'IgM', 'HLA-DR', 'CD7']
  const boxes = form.getByRole('checkbox')
  const labels = await boxes.evaluateAll((els) =>
    els.map((e) => e.getAttribute('aria-label') ?? e.closest('label')?.textContent ?? ''),
  )
  // the marker checkboxes are the ones whose label starts with a marker name
  for (let i = 0; i < labels.length; i++) {
    const label = (labels[i] ?? '').trim()
    if (/^(All|Consensus|PBMC8_|101_)/.test(label)) continue
    const want = lineage.includes(label.split(' · ')[1] ?? '')
    const box = boxes.nth(i)
    if ((await box.isChecked()) !== want) await box.setChecked(want)
  }
  const som = page.getByRole('form', { name: /FlowSOM settings/ })
  await som.getByLabel('Events per sample').fill('4000')
  await som.getByLabel('Grid width').fill('6')
  await som.getByLabel('Grid height').fill('6')
  await som.getByLabel('Metaclusters').fill('8')
  await som.getByRole('button', { name: 'Run' }).click()
  const res = page.getByRole('region', { name: 'Results of FlowSOM 1' })
  await expect(res).toBeVisible({ timeout: 180_000 })

  const diff = res.getByTestId('differential')
  await expect(diff).toBeVisible()
  await expect(diff.getByLabel('Compare by')).toHaveValue('tag:Condition')
  await expect(diff.getByLabel('Baseline level')).toHaveValue('Reference')
  await expect(diff.getByLabel('Compared level')).toHaveValue('BCR-XL')
  await expect(diff.getByLabel('Paired by')).toHaveValue('tag:Patient')
  // abundance rows first
  await expect(diff.getByTestId('differential-table').locator('tbody tr').first()).toBeVisible({
    timeout: 60_000,
  })
  // abundance defaults to the count-based mixed model, and the paired comparison finds changes
  await expect(diff.getByLabel('Test')).toHaveValue('glmm')
  const daAdj = diff
    .getByTestId('differential-table')
    .locator('tbody tr')
    .first()
    .locator('td')
    .last()
  expect(Number((await daAdj.innerText()).replace('<', ''))).toBeLessThan(0.05)
  // a key that pairs nothing is not offered
  await expect(diff.getByLabel('Paired by').locator('option')).toHaveText([
    'Not paired',
    'Tag Patient',
  ])
  // state: pS6 is among the markers the clustering did not use, and a cluster changes strongly
  await diff.getByLabel('Measure').selectOption('state')
  const rows = diff.getByTestId('differential-table').locator('tbody tr')
  await expect(rows.first()).toContainText(/pS6|pPlcg2|pErk|pAkt|pNFkB|pBtk/, { timeout: 120_000 })
  const adj = Number((await rows.first().locator('td').last().innerText()).replace('<', ''))
  expect(adj).toBeLessThan(0.05)
  await expect(diff.getByLabel('Test')).toHaveValue('parametric')
  await diff.getByLabel('Test').selectOption('limma')
  await expect(rows.first()).toContainText(/pS6|pPlcg2|pErk|pAkt|pNFkB|pBtk/, { timeout: 120_000 })
  expect(
    Number((await rows.first().locator('td').last().innerText()).replace('<', '')),
  ).toBeLessThan(0.05)

  // the plot can be coloured by a sample tag
  await res.getByLabel('Colour by').selectOption({ label: 'Condition' })
  const legend = res.getByTestId('tag-legend')
  await expect(legend).toHaveAccessibleName('Condition')
  await expect(legend.locator('li')).toHaveText(['BCR-XL', 'Reference'])
})
