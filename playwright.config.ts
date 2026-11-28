import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4287'

export default defineConfig({
  testDir: './tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 60_000,
  use: { baseURL, launchOptions: { executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }, browserName: 'chromium', trace: 'retain-on-failure', viewport: { width: 1440, height: 900 } },
  webServer: {
    command: 'pnpm exec vite preview --host 127.0.0.1 --port 4287 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
  },
})
