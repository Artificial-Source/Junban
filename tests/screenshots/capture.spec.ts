import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { seedWorkspace, CAPTURE_NOW, type SeededWorkspace } from "./seed.js";

/**
 * Reproducible README screenshot capture.
 *
 * Runs only under `pnpm screenshots:readme` (its own Playwright config). It seeds
 * one coherent synthetic workspace through supported API paths, then verifies a
 * heading/task label before capturing each image so only settled, correct states
 * are written. It never mutates developer or packaged data.
 */

const SCREENSHOTS_DIR = "screenshots";

/** Set the theme through the same localStorage key the ThemeManager reads. */
async function applyTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((value) => window.localStorage.setItem("junban-theme", value), theme);
}

/** Apply a theme and navigate to a hash route.
 *
 * The app uses hash routing, so a `goto` to a different hash is a fragment
 * navigation that does NOT reload the document — the ThemeManager would never
 * re-read the freshly-set localStorage value. Setting the hash and then forcing
 * a full `reload()` makes both the theme and the route take effect reliably. */
async function openView(page: Page, route: string, theme: "light" | "dark") {
  await applyTheme(page, theme);
  await page.evaluate((r) => {
    window.location.hash = r;
  }, route);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Views" })).toBeVisible({ timeout: 20_000 });
}

/** Wait for fonts, network idle, and animation settling (animations are ~instant
 *  because reduce_animations + reduced-motion are both active). */
async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(450);
}

async function dismissOnboardingIfPresent(page: Page) {
  const skip = page.getByRole("button", { name: "Skip" });
  if (await skip.isVisible({ timeout: 1500 }).catch(() => false)) {
    await skip.click();
  }
}

/** The webServer is considered ready once Vite (5173) responds, but the Hono
 *  backend it proxies to may still be bootstrapping. Wait for the backend health
 *  endpoint before any API call so the first test-reset does not race a 500. */
async function waitForApi(request: APIRequestContext) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await request.get("/api/health")).ok()) return;
    } catch {
      // backend not reachable yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("Screenshot backend API did not become ready in time");
}

async function captureToday(page: Page, _seed: SeededWorkspace, theme: "light" | "dark") {
  await openView(page, "/today", theme);
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("Review accessibility audit findings")).toBeVisible();
  await expect(page.getByText("Ship v1.1 release documentation")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${SCREENSHOTS_DIR}/today-${theme}.png` });
}

async function captureTaskDetail(page: Page, seed: SeededWorkspace, theme: "light" | "dark") {
  await openView(page, "/today", theme);
  await expect(page.getByText("Ship v1.1 release documentation")).toBeVisible({ timeout: 15_000 });
  await page
    .getByRole("button", { name: "Task: Ship v1.1 release documentation", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Task details" });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  // Verify rendered markdown description and a subtask before capturing.
  await expect(dialog.getByText("Publish cohesive v1.1 documentation")).toBeVisible();
  await expect(dialog.getByText("Refresh README screenshot gallery")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${SCREENSHOTS_DIR}/task-detail-${theme}.png` });
}

async function captureBoard(page: Page, seed: SeededWorkspace, theme: "light" | "dark") {
  await openView(page, `/project/${seed.projects.website}`, theme);
  await expect(
    page.getByRole("heading", { name: "Website Redesign", exact: true, level: 1 }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Redesign empty states")).toBeVisible();
  // The board always renders a leading "No section" column. Scroll it out of view
  // so the populated Backlog / In Progress / Done columns are all visible within
  // the 1440px viewport (they are real columns, not hidden fixtures).
  await page
    .getByRole("region", { name: "Backlog board column" })
    .evaluate((el) => el.scrollIntoView({ block: "nearest", inline: "start" }));
  await page.waitForTimeout(200);
  for (const name of ["Backlog", "In Progress", "Done"]) {
    const box = await page.getByRole("region", { name: `${name} board column` }).boundingBox();
    expect(box, `${name} column should be present`).not.toBeNull();
    if (box) {
      expect(box.x, `${name} column left edge on-screen`).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, `${name} column right edge on-screen`).toBeLessThanOrEqual(1440);
    }
  }
  await settle(page);
  await page.screenshot({ path: `${SCREENSHOTS_DIR}/board-${theme}.png` });
}

async function captureCalendar(page: Page, _seed: SeededWorkspace, theme: "light" | "dark") {
  await openView(page, "/calendar", theme);
  await expect(page.getByText("Publish plugin author guide")).toBeVisible({ timeout: 15_000 });
  await settle(page);
  await page.screenshot({ path: `${SCREENSHOTS_DIR}/calendar-${theme}.png` });
}

async function captureStats(page: Page, _seed: SeededWorkspace, theme: "light" | "dark") {
  await openView(page, "/stats", theme);
  await expect(page.getByRole("heading", { name: "Productivity" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("Last 7 Days")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${SCREENSHOTS_DIR}/stats-${theme}.png` });
}

async function captureMatrix(page: Page, _seed: SeededWorkspace, theme: "light" | "dark") {
  await openView(page, "/matrix", theme);
  await expect(page.getByRole("heading", { name: "Matrix" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Do First")).toBeVisible();
  await expect(page.getByText("Schedule")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${SCREENSHOTS_DIR}/matrix-${theme}.png` });
}

test("capture README screenshots", async ({ page }) => {
  // Freeze the browser clock so Today/Calendar/Stats classify the same calendar
  // day on every run (Wednesday, 2025-06-18).
  await page.clock.setFixedTime(CAPTURE_NOW);

  await waitForApi(page.request);
  const seed = await seedWorkspace(page.request);

  // Initial load establishes the origin, dismisses onboarding, and lets the
  // activated built-in views (calendar/matrix/stats) register their nav items.
  await page.goto("/");
  await dismissOnboardingIfPresent(page);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Views" })).toBeVisible({ timeout: 20_000 });

  await captureToday(page, seed, "light");
  await captureToday(page, seed, "dark");
  await captureTaskDetail(page, seed, "dark");
  await captureBoard(page, seed, "dark");
  await captureCalendar(page, seed, "dark");
  await captureStats(page, seed, "dark");
  await captureMatrix(page, seed, "dark");
});
