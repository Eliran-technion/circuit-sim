import { defineConfig, devices } from '@playwright/test';

const isCI = Boolean(process.env.CI);

/** The port of `vite preview`, fixed in packages/app/vite.config.ts. */
const previewUrl = 'http://localhost:4173';

/**
 * CI runners have no GPU, and headless Chromium no longer falls back to software WebGL by
 * itself: SwiftShader has to be asked for, or the 3D view finds no WebGL and shows its notice.
 * SOFTWARE_GL=1 does the same on a machine with a GPU.
 */
const softwareGl = isCI || process.env.SOFTWARE_GL === '1';

/**
 * Smoke tests run against the production build served by `vite preview`,
 * so they exercise exactly what gets deployed.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // Software WebGL takes a whole core of a CI runner: one test at a time there, with more
  // time for each wait, so that the simulation worker gets the processor it needs.
  ...(isCI ? { workers: 1 } : {}),
  timeout: isCI ? 90_000 : 30_000,
  expect: { timeout: isCI ? 20_000 : 5_000 },
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: previewUrl,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: softwareGl ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
        },
      },
    },
  ],
  webServer: {
    command: 'npm run build && npm run preview',
    url: previewUrl,
    reuseExistingServer: !isCI,
    timeout: 120_000,
  },
});
