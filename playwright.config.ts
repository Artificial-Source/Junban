import { defineConfig } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const E2E_API_TOKEN = process.env.E2E_API_TOKEN ?? "junban-explicit-e2e-token";
const E2E_API_PORT = process.env.E2E_API_PORT ?? String(20_000 + (process.pid % 20_000));
const DEFAULT_E2E_DB_DIRECTORY = path.join(
  tmpdir(),
  `junban-e2e-${process.getuid?.() ?? process.pid}`,
);
if (!process.env.E2E_DB_PATH) {
  // The production SQLite opener intentionally refuses to create sensitive
  // files directly beneath a shared, root-owned temp directory. Create the
  // per-user test boundary before Playwright starts its web server.
  mkdirSync(DEFAULT_E2E_DB_DIRECTORY, { recursive: true, mode: 0o700 });
}
const E2E_DB_PATH = process.env.E2E_DB_PATH ?? path.join(DEFAULT_E2E_DB_DIRECTORY, "junban.db");

export default defineConfig({
  globalSetup: "./tests/e2e/global-setup.ts",
  testDir: "tests/e2e",
  timeout: 30_000,
  retries: 1,
  workers: 1,
  reporter: process.env.CI
    ? [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]]
    : "list",
  use: {
    baseURL: "http://127.0.0.1:5173",
    viewport: { width: 1280, height: 720 },
    actionTimeout: 10_000,
    extraHTTPHeaders: { Authorization: `Bearer ${E2E_API_TOKEN}` },
    trace: "on-first-retry",
  },
  webServer: {
    command: "pnpm dev:full",
    env: {
      E2E_MODE: "true",
      API_TOKEN: E2E_API_TOKEN,
      API_PORT: E2E_API_PORT,
      DB_PATH: E2E_DB_PATH,
    },
    url: "http://127.0.0.1:5173/api/health",
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
});
