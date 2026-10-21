import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'

const root = path.resolve(import.meta.dirname, '../../..')
const DIAMOND = `${root}/fixtures/fcs/small/test_data_diamond_01.fcs`
const DEMO = `${root}/demo/demo_pbmc.fcs`
const FUZZ = `${root}/demo/beta/b4-chaos`

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    delete w.showSaveFilePicker
    delete w.showOpenFilePicker
  })
})

async function start(page: Page, errors: string[]) {
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
}

async function importFcs(page: Page, file: string, row: RegExp) {
  await page.getByTestId('fcs-input').setInputFiles(file)
  await expect(page.getByRole('row', { name: row })).toBeVisible({ timeout: 30_000 })
}

async function dropFile(page: Page, name: string, bytes: Buffer) {
  await page.evaluate(
    ({ name, data }) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(data)], name))
      for (const type of ['dragenter', 'dragover', 'drop'])
        document.body.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        )
    },
    { name, data: [...bytes] },
  )
}

/** The app is up: rail and status bar, no crash screen. */
async function alive(page: Page) {
  await expect(page.getByTestId('engine-status')).toBeVisible()
  await expect(page.getByTestId('crash-screen')).toHaveCount(0)
}

const refused: Record<string, RegExp> = {
  'bad_json.flowstate': /project\.json is not valid JSON/,
  'empty.flowstate': /Could not open empty\.flowstate/,
  'future_schema.flowstate': /made by a newer FlowState \(schema 3\); update FlowState to open it/,
  'json_null.flowstate': /This project is damaged: it holds no project/,
  'no_project_json.flowstate': /project\.json is missing/,
  'not_zip.flowstate': /not a FlowState project, or the file is incomplete/,
  'schema_missing.flowstate': /This project is damaged: it has no schema version/,
  'truncated_end.flowstate': /Could not open truncated_end\.flowstate/,
  'truncated_half.flowstate': /Could not open truncated_half\.flowstate/,
}
/** Repair note, and the samples left (samples_garbage holds one unreadable sample only). */
const repaired: Record<string, [RegExp, number]> = {
  'samples_garbage.flowstate': [/Dropped 1 sample that could not be read \(“x”\)/, 0],
  'gates_garbage.flowstate': [/Ignored 1 unknown entry \(“gates”\)/, 1],
}

test.describe('malformed projects never brick the app', () => {
  for (const [name, msg] of Object.entries(refused)) {
    test(`${name} is refused and the current project kept`, async ({ page }) => {
      const errors: string[] = []
      await start(page, errors)
      await importFcs(page, DIAMOND, /^Select test_data_diamond_01/)
      await dropFile(page, name, readFileSync(`${FUZZ}/fuzz_proj/${name}`))
      await expect(page.getByTestId('toast')).toContainText(msg, { timeout: 15_000 })
      await expect(page.getByTestId('toast')).toContainText('Your current project is unchanged')
      // refused before any question about unsaved changes
      await expect(page.getByRole('dialog', { name: /Save changes to/ })).toHaveCount(0)
      await expect(page.getByRole('row', { name: /^Select test_data_diamond_01/ })).toBeVisible()
      await alive(page)
      await page.reload()
      await alive(page)
      await expect(page.getByRole('row', { name: /^Select test_data_diamond_01/ })).toBeVisible({
        timeout: 30_000,
      })
      expect(errors).toEqual([])
    })
  }

  for (const [name, [note, rows]] of Object.entries(repaired)) {
    test(`${name} opens with a repair report`, async ({ page }) => {
      const errors: string[] = []
      await start(page, errors)
      await importFcs(page, DIAMOND, /^Select test_data_diamond_01/)
      await dropFile(page, name, readFileSync(`${FUZZ}/fuzz_proj/${name}`))
      const ask = page.getByRole('dialog', { name: /Save changes to/ })
      await ask.getByRole('button', { name: "Don't save" }).click()
      const report = page.getByRole('dialog', { name: /with repairs/ })
      await expect(report.getByTestId('repair-notes')).toContainText(note, { timeout: 15_000 })
      await report.getByRole('button', { name: 'OK' }).click()
      await expect(page).toHaveTitle(new RegExp(name.replace('.flowstate', '')))
      const samples = page.getByRole('row', { name: /^Select (?!all)/ })
      await expect(samples).toHaveCount(rows, { timeout: 30_000 })
      await alive(page)
      await page.reload()
      await alive(page)
      await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, {
        timeout: 30_000,
      })
      await expect(samples).toHaveCount(rows, { timeout: 30_000 })
      expect(errors).toEqual([])
    })
  }

  test('a damaged autosave is set aside, listed, downloadable and discardable', async ({
    page,
  }) => {
    const errors: string[] = []
    await start(page, errors)
    await importFcs(page, DIAMOND, /^Select test_data_diamond_01/)
    // wait for the autosave slot, then damage it the way a newer build would leave it
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              new Promise<number>((resolve) => {
                const q = indexedDB.open('flowstate')
                q.onsuccess = () => {
                  const r = q.result
                    .transaction('project')
                    .objectStore('project')
                    .get('autosave-index')
                  r.onsuccess = () => resolve((r.result as unknown[] | undefined)?.length ?? 0)
                }
              }),
          ),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0)
    // leave the app (its last autosave lands), damage the slot from a page without the app
    await page.goto('/favicon-32.png')
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          for (const k of Object.keys(localStorage))
            if (k.startsWith('flowstate.pending')) localStorage.removeItem(k)
          const q = indexedDB.open('flowstate')
          q.onsuccess = () => {
            const tx = q.result.transaction('project', 'readwrite')
            const st = tx.objectStore('project')
            const c = st.openCursor(IDBKeyRange.bound('autosave/', 'autosave/￿'))
            c.onsuccess = () => {
              const cur = c.result
              if (!cur) return
              cur.update({ ...(cur.value as object), schemaVersion: 7 })
              cur.continue()
            }
            tx.oncomplete = () => resolve()
            tx.onerror = () => reject(tx.error)
          }
        }),
    )
    await page.goto('/')
    await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
    const notice = page.getByTestId('quarantine-notice')
    await expect(notice).toContainText('could not be restored and was set aside')
    await expect(notice).toContainText('newer FlowState (schema 7)')
    await expect(page.getByRole('row', { name: /^Select (?!all)/ })).toHaveCount(0)
    await notice.getByRole('button', { name: /Download or discard/ }).click()
    const dlg = page.getByRole('dialog', { name: 'Open recent project' })
    const row = dlg.getByTestId('damaged-row')
    await expect(row).toHaveCount(1)
    const download = page.waitForEvent('download')
    await row.getByRole('button', { name: /^Download damaged/ }).click()
    const d = await download
    expect(d.suggestedFilename()).toMatch(/\(damaged\)\.flowstate$/)
    await row.getByRole('button', { name: /^Discard damaged/ }).click()
    await expect(dlg.getByTestId('damaged-row')).toHaveCount(0)
    await alive(page)
    expect(errors).toEqual([])
  })

  test('the crash screen offers a way out and keeps the project aside', async ({ page }) => {
    const errors: string[] = []
    await start(page, errors)
    await importFcs(page, DIAMOND, /^Select test_data_diamond_01/)
    await page.evaluate(() => localStorage.setItem('flowstate.crashTest', '1'))
    await page.reload()
    const crash = page.getByTestId('crash-screen')
    await expect(crash).toContainText('Something went wrong', { timeout: 30_000 })
    await expect(crash.getByRole('button', { name: 'Reload' })).toBeVisible()
    await crash.getByText('Details').click()
    await expect(crash).toContainText('Crash test')
    const download = page.waitForEvent('download')
    await crash.getByRole('button', { name: 'Download the damaged project' }).click()
    expect((await download).suggestedFilename()).toMatch(/\(damaged\)\.flowstate$/)
    await crash.getByRole('button', { name: 'Start a new project' }).click()
    await expect(crash).toHaveCount(0)
    await alive(page)
    await expect(page.getByRole('row', { name: /^Select (?!all)/ })).toHaveCount(0)
    // the project that failed is listed as damaged, not lost
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('Open recent')
    await page.keyboard.press('Enter')
    await expect(
      page.getByRole('dialog', { name: 'Open recent project' }).getByTestId('damaged-row'),
    ).toHaveCount(1)
    expect(errors.filter((e) => !e.includes('Crash test'))).toEqual([])
  })
})

test.describe('FCS files that disagree with themselves', () => {
  test('mismatched $PAR is refused, NaN channels are reported, messages are human', async ({
    page,
  }) => {
    const errors: string[] = []
    await start(page, errors)
    const f = (n: string) => `${FUZZ}/fuzz/${n}`
    await page
      .getByTestId('fcs-input')
      .setInputFiles([
        f('par_mismatch_less.fcs'),
        f('par_huge.fcs'),
        f('cut_mid_data.fcs'),
        f('header_only.fcs'),
        f('par_nonnumeric.fcs'),
        f('nan_inf.fcs'),
      ])
    const report = page.getByTestId('import-report')
    await expect(report).toBeVisible({ timeout: 30_000 })
    const failed = page.getByLabel('Failed files')
    await expect(failed).toContainText(
      'par_mismatch_less.fcs: The header says 6 parameters (24 bytes per event) but the DATA segment holds 160,000 bytes',
    )
    await expect(failed).toContainText('(that is 8 parameters)')
    await expect(failed).toContainText(
      'par_huge.fcs: Corrupt header: $PAR=2,000,000,000 is not a plausible parameter count',
    )
    await expect(failed).toContainText(
      'cut_mid_data.fcs: The file is truncated (expected 160,000 bytes of data, found 120,000; 75 % present)',
    )
    await expect(failed).toContainText('header_only.fcs: The file is truncated')
    await expect(failed).toContainText('par_nonnumeric.fcs: Corrupt header: keyword $PAR')
    await expect(failed).not.toContainText('Not an FCS file')
    await expect(report).toContainText('CD19: all values are NaN or infinite')
    await expect(report).toContainText('CD3: 715 events have NaN or infinite values')
    expect(errors).toEqual([])
  })
})

test.describe('analysis worker', () => {
  async function runPca(page: Page) {
    await page.getByRole('button', { name: 'Advanced analysis', exact: true }).click()
    await expect(page.getByTestId('analysis-view')).toBeVisible()
    await page.getByRole('button', { name: /^PCA/ }).click()
    await page
      .getByRole('form', { name: /PCA settings/ })
      .getByRole('button', { name: 'Run' })
      .click()
  }

  test('runs offline once the engine has loaded', async ({ page, context }) => {
    test.setTimeout(120_000)
    const errors: string[] = []
    await start(page, errors)
    await importFcs(page, DEMO, /^Select demo_pbmc/)
    // the analysis worker is preloaded after the engine starts
    await page.waitForTimeout(3000)
    await context.setOffline(true)
    await runPca(page)
    await expect(page.getByRole('region', { name: 'Results of PCA 1' })).toBeVisible({
      timeout: 60_000,
    })
    await context.setOffline(false)
    expect(errors).toEqual([])
  })

  test('a worker that cannot load fails the run at once with a clear error', async ({ page }) => {
    test.setTimeout(120_000)
    const errors: string[] = []
    await page.route(/fit-worker/, (r) => r.abort())
    await start(page, errors)
    await importFcs(page, DEMO, /^Select demo_pbmc/)
    await runPca(page)
    await expect(page.getByText(/Could not load the analysis worker/).first()).toBeVisible({
      timeout: 15_000,
    })
    expect(errors).toEqual([])
  })
})
