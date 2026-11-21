import { defineConfig, devices } from '@playwright/test'

// FS_E2E_PORT / FS_E2E_DIST let several suites run side by side (each on its own build and port).
const port = Number(process.env.FS_E2E_PORT ?? 4173)
const dist = process.env.FS_E2E_DIST ? ` --outDir ${process.env.FS_E2E_DIST}` : ''
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  // The default (half the machine's cores) overruns a Slurm allocation, which sees every core of
  // the node but owns a few: tests then time out under load. FS_E2E_WORKERS raises or lowers it.
  workers: Number(process.env.FS_E2E_WORKERS) || 4,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'retain-on-failure',
    // "Try with sample data" loads the 19 tutorial files; the suite uses the three small ones
    // unless a test removes this key (samples-tutorial.spec.ts).
    storageState: {
      cookies: [],
      origins: [
        {
          origin: `http://localhost:${port}`,
          localStorage: [
            { name: 'flowstate.samples', value: 'basic' },
            // the app on its own, without FlowState's tab bar (tabs.spec.ts turns tabs back on)
            { name: 'flowstate.tabs.off', value: '1' },
            // the suite reloads with data and expects the session back without a question
            {
              name: 'flowstate.settings',
              value: JSON.stringify({
                state: { startup: 'continue', gatingLayout: 'grid' },
                version: 4,
              }),
            },
          ],
        },
      ],
    },
  },
  webServer: {
    command: `pnpm --filter @flowstate/web preview --port ${port} --strictPort${dist}`,
    port,
    reuseExistingServer: !process.env.CI,
    cwd: '../..',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
})
