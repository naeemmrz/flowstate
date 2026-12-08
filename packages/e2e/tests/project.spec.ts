import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'

const demo = path.resolve(import.meta.dirname, '../../../demo/demo_pbmc.fcs')

// Headless Chromium can't drive the File System Access pickers: exercise the download fallback.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    delete w.showSaveFilePicker
    delete w.showOpenFilePicker
  })
})

async function dropProject(page: Page, name: string, bytes: Buffer) {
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

test('save downloads a project, tracks unsaved changes and guards replacing it', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  const status = page.getByTestId('project-name')
  await expect(status).toHaveAttribute('data-dirty', 'false')
  await expect(page).toHaveTitle('Untitled — FlowState')

  // first data in an unsaved project: dirty, plus a non-blocking offer to save
  await page.getByTestId('fcs-input').setInputFiles(demo)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(status).toHaveAttribute('data-dirty', 'true')
  await expect(page).toHaveTitle('• Untitled — FlowState')
  await expect(page.getByTestId('save-prompt')).toBeVisible()

  // Ctrl+S falls back to a download and marks the project clean
  const download = page.waitForEvent('download')
  await page.keyboard.press('ControlOrMeta+s')
  const d = await download
  // an untitled project is named after its first sample, not "Untitled"
  expect(d.suggestedFilename()).toBe('demo_pbmc.flowstate')
  const saved = readFileSync(await d.path())
  expect(saved.subarray(0, 2).toString()).toBe('PK')
  await expect(status).toHaveAttribute('data-dirty', 'false')
  await expect(page.getByTestId('save-prompt')).toHaveCount(0)
  await expect(page).toHaveTitle('demo_pbmc — FlowState')

  // an edit makes it dirty again
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Treated')
  await page.keyboard.press('Enter')
  await expect(status).toHaveAttribute('data-dirty', 'true')

  // Open with unsaved changes asks first; Cancel keeps everything
  await page.keyboard.press('ControlOrMeta+o')
  const ask = page.getByRole('dialog', { name: /Save changes to/ })
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByRole('option', { name: /Treated/ })).toBeVisible()
  await expect(status).toHaveAttribute('data-dirty', 'true')

  // New project: Don't save discards
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('New project')
  await page.keyboard.press('Enter')
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: "Don't save" }).click()
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toHaveCount(0)
  await expect(status).toHaveAttribute('data-dirty', 'false')

  // dropping a .flowstate opens it (FCS bytes come back from the bundle)
  await dropProject(page, 'Run 7.flowstate', saved)
  await expect(page.getByRole('row', { name: /^Select demo_pbmc/ })).toBeVisible({
    timeout: 30_000,
  })
  await expect(status).toHaveText('Run 7')
  await expect(status).toHaveAttribute('data-dirty', 'false')
  await expect(page.getByTestId('toast')).toContainText('Opened Run 7.flowstate')

  // dirty again, then Open → Save from the dialog downloads under the opened name, then the picker opens
  await page.getByRole('button', { name: 'New group' }).click()
  await page.getByLabel('New group name').fill('Second')
  await page.keyboard.press('Enter')
  await expect(status).toHaveAttribute('data-dirty', 'true')
  const second = page.waitForEvent('download')
  const chooser = page.waitForEvent('filechooser')
  await page.keyboard.press('ControlOrMeta+o')
  await ask.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await second).suggestedFilename()).toBe('Run 7.flowstate')
  await (await chooser).setFiles({
    name: 'Other.flowstate',
    mimeType: 'application/zip',
    buffer: saved,
  })
  await expect(status).toHaveText('Other')
  await expect(page.getByRole('option', { name: /Second/ })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Ctrl+O opens a file chooser without the File System Access picker, and when the picker fails', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  // no showOpenFilePicker (this file's beforeEach): the plain file input opens at once
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.keyboard.press('ControlOrMeta+o'),
  ])
  expect(chooser.isMultiple()).toBe(false)
  await chooser.setFiles([])

  // a picker that gives up at once (never shown, the key press used up): one more click opens it
  await page.evaluate(() => {
    ;(window as unknown as Record<string, unknown>).showOpenFilePicker = () =>
      Promise.reject(new DOMException('no picker here', 'AbortError'))
    // as the real picker does, it uses up the key press
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false } })
  })
  await page.keyboard.press('ControlOrMeta+o')
  const ask = page.getByTestId('confirm-dialog')
  await expect(ask).toContainText('Choose the FlowState project')
  const [again] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Choose file…' }).click(),
  ])
  await again.setFiles([])
})
