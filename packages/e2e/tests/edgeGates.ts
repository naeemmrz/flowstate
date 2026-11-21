import type { Page } from '@playwright/test'

/**
 * Turn on FlowJo-style edge gates (Settings > Gates drawn to the axis > Run on beyond the axis)
 * before the app loads: gates drawn or dragged onto the end of the scale open at once.
 */
export async function flowjoEdges(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const k = 'flowstate.settings'
    try {
      const v = JSON.parse(localStorage.getItem(k) ?? '{"state":{},"version":4}')
      v.state = { ...(v.state ?? {}), edgeGates: 'open' }
      localStorage.setItem(k, JSON.stringify(v))
    } catch {
      // storage blocked: the test then sees the default
    }
  })
}
