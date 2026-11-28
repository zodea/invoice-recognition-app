import { chromium, defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const baseURL = 'http://127.0.0.1:4287'

const localEdge = process.platform === 'win32' && !existsSync(chromium.executablePath())
  ? [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].flatMap(root => root ? [join(root,'Microsoft','Edge','Application','msedge.exe')] : []).find(existsSync)
  : undefined
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || localEdge

export default defineConfig({
  testDir: './tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  workers: 3,
  retries: 0,
  timeout: 60_000,
  use: { baseURL, launchOptions: { executablePath }, browserName: 'chromium', trace: 'retain-on-failure', viewport: { width: 1440, height: 900 } },
  webServer: {
    command: 'pnpm exec vite preview --host 127.0.0.1 --port 4287 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
  },
})
