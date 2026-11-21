import { borrowParentTauri, inTabFrame, TabHost } from '@flowstate/ui'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

/**
 * The page is either the tab host (the window: a tab bar, each tab this app in an iframe) or one
 * tab's app. `flowstate.tabs.off` in localStorage (or `?tabs=0`) runs the app on its own, without
 * the tab bar; the end-to-end tests use that.
 */
function tabsOff(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get('tabs') === '0') return true
    return localStorage.getItem('flowstate.tabs.off') === '1'
  } catch {
    return false
  }
}

const frame = inTabFrame()
// a tab of the desktop app talks to the native side through the window's IPC bridge
if (frame) borrowParentTauri()
const host = !frame && !tabsOff()

const root = document.getElementById('root')
if (!root) throw new Error('#root missing')
createRoot(root).render(<StrictMode>{host ? <TabHost /> : <App />}</StrictMode>)
