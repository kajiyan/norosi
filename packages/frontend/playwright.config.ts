import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright Configuration for GeoRelationalNFT E2E Tests
 *
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  testDir: './e2e',

  // Global test timeout (60 seconds instead of default 30s)
  timeout: 60000,

  // Run tests in files in parallel
  fullyParallel: true,

  // Fail the build on CI if you accidentally left test.only in the source code
  forbidOnly: !!process.env.CI,

  // Retry on CI only
  retries: process.env.CI ? 2 : 0,

  // Opt out of parallel tests on CI
  workers: process.env.CI ? 1 : undefined,

  // Reporter to use
  reporter: 'html',

  // Shared settings for all the projects below
  use: {
    // Base URL to use in actions like `await page.goto('/')`
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'https://localhost:3443',

    // Collect trace when retrying the failed test
    trace: 'on-first-retry',

    // Screenshot on failure
    screenshot: 'only-on-failure',

    // Ignore HTTPS errors for local development
    ignoreHTTPSErrors: true,

    // The specs read English copy. Japanese is the default, so an en-US browser is sent
    // to /en by the proxy's language detection on its first (external) page load.
    locale: 'en-US',
  },

  // Configure projects for major browsers
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // fake camera: getUserMedia をユーザー操作なしで自動許可・自動デバイス供給
        // (AR 起動系 e2e — e2e/ar-startup-console.spec.ts、8th Wall 版 — で利用。
        // 旧 ONNX 版は撤去済み: git tag `onnx-skyseg-final`)
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },

    // Firefox tests temporarily disabled due to SSL certificate issues
    // TODO: Fix Firefox SSL certificate acceptance for self-signed certificates
    // {
    //   name: 'firefox',
    //   use: {
    //     ...devices['Desktop Firefox'],
    //     launchOptions: {
    //       firefoxUserPrefs: {
    //         'security.enterprise_roots.enabled': true,
    //         'security.cert_pinning.enforcement_level': 0,
    //       },
    //     },
    //   },
    // },

    // norosi-3d-smoke は Chromium 専用 launch 引数 (--use-angle) を前提とする
    // norosi-smoke-parity は「Chromium が GPU 実行する CSS 参照フィルタ」を
    // 基準にした WebGL 移植のパリティ契約 + Chromium 専用 launch 引数
    // (--use-angle) を前提とするため、非 Chromium プロジェクトでは除外する
    // genkouyoushi-input は CDP で IME を注入するため Chromium 系のみ
    // （Mobile Chrome = Android UA では走らせ、Android 分岐を実 UA で踏む）
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testIgnore: [
        '**/norosi-smoke-parity.spec.ts',
        '**/norosi-3d-smoke.spec.ts',
        '**/genkouyoushi-input.spec.ts',
      ],
    },

    // Test against mobile viewports
    {
      name: 'Mobile Chrome',
      use: { ...devices['Pixel 5'] },
      testIgnore: ['**/norosi-smoke-parity.spec.ts', '**/norosi-3d-smoke.spec.ts'],
    },
    {
      name: 'Mobile Safari',
      use: { ...devices['iPhone 12'] },
      testIgnore: [
        '**/norosi-smoke-parity.spec.ts',
        '**/norosi-3d-smoke.spec.ts',
        '**/genkouyoushi-input.spec.ts',
      ],
    },
  ],

  // Run your local dev server before starting the tests
  webServer: {
    command: 'pnpm dev:ssl',
    url: 'https://localhost:3443',
    reuseExistingServer: !process.env.CI,
    ignoreHTTPSErrors: true,
    timeout: 120 * 1000, // 2 minutes
  },
});
