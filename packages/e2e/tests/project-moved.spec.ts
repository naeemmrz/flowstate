import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const DEMO = fileURLToPath(new URL('../../../demo/demo_pbmc.fcs', import.meta.url))

test('saving a project whose file was moved or deleted asks where to save it (Save as)', async ({
  page,
}) => {
  test.setTimeout(90_000)
  // The save picker hands out real files in the browser's private file system, so one can be
  // deleted behind the app's back, as when the .flowstate file is moved or removed on disk.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    let picks = 0
    w.showSaveFilePicker = async () => {
      picks += 1
      w.__picks = picks
      const root = await navigator.storage.getDirectory()
      return root.getFileHandle(picks === 1 ? 'First.flowstate' : 'Second.flowstate', {
        create: true,
      })
    }
    delete w.showOpenFilePicker
  })
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await page.getByTestId('fcs-input').setInputFiles(DEMO)
  await expect(page.getByRole('row', { name: /demo_pbmc/ })).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByText('Saved First.flowstate')).toBeVisible({ timeout: 30_000 })
  const size = (name: string) =>
    page.evaluate(async (n) => {
      const root = await navigator.storage.getDirectory()
      return (await (await root.getFileHandle(n)).getFile()).size
    }, name)
  expect(await size('First.flowstate')).toBeGreaterThan(1000)

  // the file goes away; Save asks for a new place instead of failing
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry('First.flowstate')
  })
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByText('Saved Second.flowstate')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/Save failed/)).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __picks: number }).__picks)).toBe(2)
  expect(await size('Second.flowstate')).toBeGreaterThan(1000)
  // the deleted file is not written back where it was
  const back = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    return root
      .getFileHandle('First.flowstate')
      .then(() => true)
      .catch(() => false)
  })
  expect(back).toBe(false)
})
