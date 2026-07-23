import { defineConfig } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Isolated Playwright config for README screenshot capture.
 *
 * This config is deliberately separate from `playwright.config.ts` (the ordinary
 * E2E suite) so that `pnpm test:e2e` and `pnpm test` never regenerate tracked
 * images. It starts the same isolated server-backed graph (`pnpm dev:full`)
 * against a private disposable database and an explicit synthetic API token,
 * and never touches repo dev data, packaged AppData, or real user data.
 *
 * Run it explicitly with `pnpm screenshots:readme`.
 */
const SCREENSHOT_API_TOKEN = process.env.SCREENSHOT_API_TOKEN ?? "junban-readme-screenshot-token";
const SCREENSHOT_API_PORT = process.env.SCREENSHOT_API_PORT ?? "4877";

// The production SQLite opener refuses to create sensitive files directly beneath
// a shared, group/other-writable temp directory. Create a private per-user
// boundary (mode 0o700) before the capture server starts, mirroring the E2E
// config's safety requirement.
const screenshotDbDirectory = path.join(
  tmpdir(),
  `junban-screenshots-${process.getuid?.() ?? process.pid}`,
);
if (!process.env.SCREENSHOT_DB_PATH) {
  mkdirSync(screenshotDbDirectory, { recursive: true, mode: 0o700 });
}
const SCREENSHOT_DB_PATH =
  process.env.SCREENSHOT_DB_PATH ?? path.join(screenshotDbDirectory, "junban.db");

export default defineConfig({
  testDir: "tests/screenshots",
  globalTeardown: "./tests/screenshots/global-teardown.ts",
  timeout: 120_000,
  // Deterministic, single-worker capture. No retries: a failed verified state
  // should surface immediately rather than producing half-rendered images.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5173",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    // The browser context supplies the explicit synthetic token to every
    // request (including the app's own fetches) — no network-derived credential.
    extraHTTPHeaders: { Authorization: `Bearer ${SCREENSHOT_API_TOKEN}` },
    // Disable transitions/animations so views are captured in their settled state.
    reducedMotion: "reduce",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm dev:full",
    env: {
      E2E_MODE: "true",
      API_TOKEN: SCREENSHOT_API_TOKEN,
      API_PORT: SCREENSHOT_API_PORT,
      DB_PATH: SCREENSHOT_DB_PATH,
    },
    url: "http://127.0.0.1:5173",
    reuseExistingServer: false,
    timeout: 90_000,
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
});
