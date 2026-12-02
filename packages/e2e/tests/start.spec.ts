import { expect, test } from '@playwright/test'

const ASK = JSON.stringify({ state: { startup: 'ask' }, version: 4 })

test('a session from last time asks what to do; the project menu starts a new one', async ({
  page,
}) => {
  test.setTimeout(120_000)
  // seeded once per tab: a reload must keep what the test chose in Settings afterwards
  await page.addInitScript((v) => {
    if (sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', '1')
    localStorage.setItem('flowstate.settings', v)
  }, ASK)
  await page.goto('/')
  await expect(page.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  // nothing to restore the first time: no question
  await expect(page.getByTestId('start-dialog')).toHaveCount(0)
  await page.getByTestId('load-samples').click()
  await expect(page.locator('.fsx-ws-count')).toHaveText('3 samples')
  await page.waitForTimeout(1500) // autosave
  await page.reload()
  const ask = page.getByTestId('start-dialog')
  await expect(ask).toContainText('3 samples', { timeout: 30_000 })
  await expect(ask).toContainText('not saved to a file yet')
  await expect(ask).toContainText('already open')
  // the dialog says it; no restore toast behind it
  await expect(page.getByText('Last session restored')).toHaveCount(0)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.locator('.fsx-ws-count')).toHaveText('3 samples')

  // the project menu in the status bar
  await page.getByTestId('project-name').click()
  for (const name of [
    'New project',
    'Open project…',
    'Open recent…',
    'Save project',
    'Save project as…',
  ])
    await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible()
  await page.getByRole('menuitem', { name: 'New project' }).click()
  // unsaved samples: the question about saving comes first, with its save location
  await expect(page.getByRole('dialog', { name: /Save changes to/ })).toBeVisible()
  await page.getByRole('button', { name: "Don't save" }).click()
  await expect(page.getByTestId('load-samples')).toBeVisible()

  // "always continue" is remembered
  await page.getByTestId('load-samples').click()
  await expect(page.locator('.fsx-ws-count')).toHaveText('3 samples')
  await page.waitForTimeout(1500)
  await page.reload()
  await expect(page.getByTestId('start-dialog')).toBeVisible({ timeout: 30_000 })
  await page.getByLabel('Always continue where I left off').check()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.reload()
  await expect(page.locator('.fsx-ws-count')).toHaveText('3 samples', { timeout: 30_000 })
  await expect(page.getByTestId('start-dialog')).toHaveCount(0)
})

test('with tabs on, a reload asks too when Settings say "Ask me"; Tab reaches the tab bar', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.addInitScript((v) => {
    localStorage.removeItem('flowstate.tabs.off')
    if (sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', '1')
    localStorage.setItem('flowstate.settings', v)
  }, ASK)
  await page.goto('/')
  const app = page.frameLocator('.fs-tabpanel.is-active iframe')
  await expect(app.getByTestId('engine-status')).toContainText(/engine v\d/, { timeout: 30_000 })
  await expect(app.getByTestId('start-dialog')).toHaveCount(0)
  await app.getByTestId('load-samples').click()
  await expect(app.locator('.fsx-ws-count')).toHaveText('3 samples', { timeout: 30_000 })
  await expect(app.getByTestId('autosave-status')).toBeVisible({ timeout: 15_000 })
  await page.reload()
  const ask = app.getByTestId('start-dialog')
  await expect(ask).toContainText('3 samples', { timeout: 30_000 })
  await app.getByRole('button', { name: 'Continue' }).click()
  await expect(ask).toHaveCount(0)

  // the frame's first Tab stop leads to the tab bar; the frame has a name
  await expect(page.getByTestId('tab-frame')).toHaveAttribute('title', /^FlowState: /)
  const skip = app.getByTestId('skip-tabbar')
  await skip.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('tab')).toBeFocused()

  // ? pressed on the tab bar opens the shortcut sheet in the tab in front
  await page.keyboard.press('Shift+?')
  await expect(app.getByTestId('shortcuts-sheet')).toBeVisible()
})
