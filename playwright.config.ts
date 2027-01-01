import { defineConfig, devices } from "@playwright/test";

// Keep staged expectations out of both the source tree and the failure artifacts.
const immutableScreenshotPath =
  "target/playwright-snapshots/{projectName}/{testFilePath}/{arg}{-platform}{ext}";

/** Production scenarios use dist; visual and offline fixture scenarios opt into target/qa-web. */
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: "list",
  updateSnapshots: "none",
  use: {
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "functional",
      testMatch:
        /(?:functional|workspace-quality|product-(?:shell|backup|capture|planning|plugin-author|recovery|live)|rc-[\w-]+)\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
    ...(process.env.JUNBAN_PRODUCT_WEBKIT === "1"
      ? [
          {
            name: "product-webkit",
            testMatch: /product-(?:shell|backup|capture|planning|recovery|live)\.spec\.ts$/,
            use: { ...devices["Desktop Safari"], reducedMotion: "reduce" as const },
          },
        ]
      : []),
    {
      name: "visual-product",
      testMatch: /product-visual\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        timezoneId: "UTC",
        locale: "en-US",
        reducedMotion: "reduce",
      },
    },
    {
      name: "visual-phase-2",
      testMatch: /visual-phase-2\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: "visual-phase-3",
      expect: { toHaveScreenshot: { pathTemplate: immutableScreenshotPath } },
      testMatch: /visual-phase-3\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: "visual-phase-4",
      testMatch: /visual-phase-4\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
      },
    },
    {
      name: "visual-phase-6",
      testMatch: /visual-phase-6\.spec\.ts/,
      expect: { toHaveScreenshot: { pathTemplate: immutableScreenshotPath } },
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        reducedMotion: "reduce",
      },
    },
    {
      name: "visual-phase-7",
      testMatch: /visual-phase-7\.spec\.ts/,
      expect: { toHaveScreenshot: { pathTemplate: immutableScreenshotPath } },
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: 1,
        reducedMotion: "reduce",
      },
    },
    {
      name: "axe",
      testMatch: /axe\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: "axe-phase-6",
      testMatch: /axe-phase-6\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
      },
    },
    {
      name: "functional-phase-6-voice",
      testMatch: /functional-phase-6-voice\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: "lazy-network-phase-6",
      testMatch: /lazy-network-phase-6\.spec\.ts/,
      timeout: 120_000,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});
