import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import path from "node:path";

const E2E_API_TOKEN = process.env.E2E_API_TOKEN ?? "junban-explicit-e2e-token";
const E2E_DB_PATH =
  process.env.E2E_DB_PATH ??
  path.join(tmpdir(), `junban-e2e-${process.getuid?.() ?? process.pid}`, "junban.db");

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
    baseURL: "http://localhost:5173",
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
      DB_PATH: E2E_DB_PATH,
    },
    url: "http://localhost:5173",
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
