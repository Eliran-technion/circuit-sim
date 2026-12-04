import { defineConfig, devices } from '@playwright/test';

const isCI = Boolean(process.env.CI);

/** The port of `vite preview`, fixed in packages/app/vite.config.ts. */
const previewUrl = 'http://localhost:4173';

/**
 * Smoke tests run against the production build served by `vite preview`,
 * so they exercise exactly what gets deployed.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: previewUrl,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run build && npm run preview',
    url: previewUrl,
    reuseExistingServer: !isCI,
    timeout: 120_000,
  },
});
