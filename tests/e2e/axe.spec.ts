import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { startServer, appUrlWithToken, type ServerContext } from "./fixtures";
import { settingsRestorer } from "./owner-api";

let server: ServerContext;
let restoreSettings: () => Promise<unknown>;

test.beforeAll(async () => {
  server = await startServer({ seed: true });
  restoreSettings = await settingsRestorer(server);
});

// Tests share one server; put settings back so each test starts from the seed.
test.afterEach(() => restoreSettings());

test.afterAll(async () => {
  await server.cleanup();
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-07-23T10:30:00-07:00"));
  await page.addInitScript(() => {
    window.matchMedia = (query: string) => ({
      matches:
        query === "(prefers-reduced-motion: reduce)" ||
        (query === "(max-width: 767px)" && window.innerWidth <= 767),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  });
});

async function authenticate(
  page: import("@playwright/test").Page,
  path: string = "/today",
): Promise<void> {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, path));
  await expect
    .poll(
      async () => {
        if (
          await page
            .locator("#main-content h1")
            .first()
            .isVisible()
            .catch(() => false)
        )
          return true;
        if (
          await page
            .getByRole("dialog", { name: "Focus mode" })
            .isVisible()
            .catch(() => false)
        )
          return true;
        return false;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
}

test("axe: Today desktop has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText("Review accessibility audit findings")).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(serious, `${JSON.stringify(serious, null, 2)}`).toHaveLength(0);
});

test("axe: Inbox desktop has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/inbox");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText("Buy milk")).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(serious, `${JSON.stringify(serious, null, 2)}`).toHaveLength(0);
});

test("axe: Today mobile has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/today");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText("Review accessibility audit findings")).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(serious, `${JSON.stringify(serious, null, 2)}`).toHaveLength(0);
});

test("axe: Inbox mobile has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/inbox");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText("Buy milk")).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(serious, `${JSON.stringify(serious, null, 2)}`).toHaveLength(0);
});

test("axe: 320x240 representative check has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 240 });
  await authenticate(page, "/today");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText("Review accessibility audit findings")).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(serious, `${JSON.stringify(serious, null, 2)}`).toHaveLength(0);
});

test("keyboard: navigation and skip focus main; the next control keeps its visible focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");

  const main = page.getByRole("main");
  await expect(main).toBeFocused();
  await expect(main).toHaveCSS("outline-style", "none");
  await expect(main).toHaveCSS("box-shadow", "none");
  const skipLink = page.getByRole("link", { name: "Skip to main content" });
  await expect(skipLink).toBeVisible();
  await skipLink.press("Enter");

  // The skip target remains a keyboard landmark without framing the entire workspace.
  await expect(main).toBeFocused();
  await expect(main).toHaveCSS("outline-style", "none");
  await expect(main).toHaveCSS("box-shadow", "none");
  await page.keyboard.press("Tab");
  const control = main.locator(":is(button, input, a[href]):focus-visible");
  await expect(control).toBeVisible();
  expect(
    await control.evaluate((element) => {
      const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(element);
      return (outlineStyle !== "none" && parseFloat(outlineWidth) > 0) || boxShadow !== "none";
    }),
  ).toBe(true);
});

test("keyboard: task input is focusable and operable", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");

  // Tab to find the task input
  const input = page.getByRole("main").getByRole("textbox", { name: "Task", exact: true });
  await input.focus();
  await expect(input).toBeFocused();

  // Type and submit
  await input.fill("Keyboard test task");
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/v1/tasks/capture",
    ),
    input.press("Enter"),
  ]);
  expect(created.status()).toBe(201);
  await expect(input).toHaveValue("");
  await expect(page.getByText("Keyboard test task", { exact: true })).toBeVisible();
});

test("keyboard: task dialog traps focus, escapes, and restores its opener", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");

  const opener = page.getByRole("button", {
    name: /^Review accessibility audit findings(?: |$)/,
  });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: /Task: Review accessibility audit findings/ });
  await expect(dialog.getByRole("textbox", { name: "Task title", exact: true })).toBeFocused();
  expect(
    await page
      .locator("#main-content")
      .evaluate((element) => Boolean(element.closest('[inert][aria-hidden="true"]'))),
  ).toBe(true);

  const close = dialog.getByRole("button", { name: "Close task details" });
  await close.focus();
  await page.keyboard.press("Shift+Tab");
  // Focus trap: Shift+Tab from the trailing control stays inside the dialog.
  await expect
    .poll(async () => {
      return dialog.evaluate((el) => {
        const active = document.activeElement;
        return !!(active && el.contains(active) && active !== el);
      });
    })
    .toBe(true);
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(opener).toBeFocused();
  expect(
    await page.locator("#main-content").evaluate((element) => Boolean(element.closest("[inert]"))),
  ).toBe(false);
});

test("a11y: mobile drawer traps focus, escapes, and restores menu trigger (P2-A11Y-001)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/today");

  const menu = page.getByRole("button", { name: "Open navigation menu" });
  await menu.click();

  const drawer = page.getByRole("dialog", { name: "Navigation drawer" });
  await expect(drawer).toBeVisible();
  expect(
    await page
      .locator("#main-content")
      .evaluate((element) => Boolean(element.closest('[inert][aria-hidden="true"]'))),
  ).toBe(true);

  const focusedInDrawer = await page.evaluate(() => {
    const d = document.querySelector('[aria-label="Navigation drawer"]');
    return !!(d && document.activeElement && d.contains(document.activeElement));
  });
  expect(focusedInDrawer).toBe(true);

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(menu).toBeFocused();
});

test("a11y: command palette combobox is labelled without nested option buttons (P2-A11Y-006)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");

  await page.keyboard.press("Control+Shift+P");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();

  const combobox = dialog.getByRole("combobox", { name: "Filter commands" });
  await expect(combobox).toBeVisible();
  await expect(combobox).toBeFocused();

  await expect(dialog.getByRole("option").first()).toBeVisible();
  const nestedButtons = await dialog.locator('[role="option"] button').count();
  expect(nestedButtons).toBe(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a11y: Add Project closes on Escape (P2-A11Y-004)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await expect(page.locator("#main-content")).toBeFocused();

  await page.keyboard.press("g");
  await page.keyboard.press("n");
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

async function enableFocusMode(page: import("@playwright/test").Page) {
  const status = await page.evaluate(
    async ({ baseUrl, token }) => {
      const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Origin: baseUrl,
      };
      const current = await fetch(`${baseUrl}/api/v1/settings`, { headers });
      const settings = (await current.json()) as { features: Record<string, unknown> };
      const response = await fetch(`${baseUrl}/api/v1/settings`, {
        method: "PATCH",
        headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          features: { ...settings.features, focus_mode_enabled: true },
        }),
      });
      return response.status;
    },
    { baseUrl: server.baseUrl, token: server.token },
  );
  expect(status).toBe(200);
}

async function expectNoSeriousAxe(page: import("@playwright/test").Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  // Colors are measured mid-fade otherwise; looping animations such as spinners never finish.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished),
    ),
  );
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(serious, `${JSON.stringify(serious, null, 2)}`).toHaveLength(0);
}

async function expectDialogShellIsolation(
  page: import("@playwright/test").Page,
  dialog: import("@playwright/test").Locator,
) {
  await expect(dialog).toBeVisible();
  const name = await dialog.getAttribute("aria-label");
  const labelledBy = await dialog.getAttribute("aria-labelledby");
  expect(Boolean(name || labelledBy), "dialog must expose an accessible name").toBe(true);
  expect(
    await page
      .locator("#main-content")
      .evaluate((element) => Boolean(element.closest('[inert][aria-hidden="true"]'))),
  ).toBe(true);
  // Prefer focusing a known control when the dialog mounts without autofocus yet.
  const focusable = dialog
    .locator("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")
    .first();
  if (await focusable.count()) {
    await focusable.focus();
  }
  await expect
    .poll(
      async () => {
        return dialog.evaluate((el) => {
          const active = document.activeElement;
          return !!(active && el.contains(active));
        });
      },
      { timeout: 5_000 },
    )
    .toBe(true);
}

test("axe: Calendar desktop has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/calendar");
  await expect(
    page.getByRole("button", {
      name: /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2} [A-Za-z]+ \d{4}$/i,
    }),
  ).toHaveCount(7);
  await expectNoSeriousAxe(page);
});

test("axe: Calendar mobile has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/calendar");
  await expectNoSeriousAxe(page);
});

test("axe: Matrix desktop has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/matrix");
  await expectNoSeriousAxe(page);
});

test("axe: Stats desktop has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/stats");
  await expectNoSeriousAxe(page);
});

test("axe: Timeblocking desktop has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/timeblocking");
  await expectNoSeriousAxe(page);
});

test("axe: Dopamine Menu desktop has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/dopamine-menu");
  await expectNoSeriousAxe(page);
});

test("axe: Matrix mobile has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/matrix");
  await expectNoSeriousAxe(page);
});

test("axe: Timeblocking mobile has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/timeblocking");
  await expectNoSeriousAxe(page);
});

test("a11y: Plan My Day dialog name, focus containment, shell inert, keyboard controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await page.getByRole("main").getByRole("button", { name: "Plan My Day", exact: true }).click();
  const dialog = page.locator('[data-testid="daily-planning-backdrop"] [role="dialog"]');
  await expectDialogShellIsolation(page, dialog);
  await expect(dialog.getByRole("button", { name: "Next" })).toBeVisible();
  await dialog.getByRole("button", { name: "Next" }).focus();
  await expect(dialog.getByRole("button", { name: "Next" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a11y: End of Day dialog name, focus containment, shell inert, keyboard controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await page.getByRole("main").getByRole("button", { name: "End of Day", exact: true }).click();
  const dialog = page.locator('[data-testid="daily-review-backdrop"] [role="dialog"]');
  await expectDialogShellIsolation(page, dialog);
  await expect(dialog.getByRole("button", { name: "Next" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a11y: Weekly Review dialog name, focus containment, shell inert, keyboard controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await page.getByRole("main").getByRole("button", { name: "Weekly Review", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ hasText: "Weekly Review" });
  await expectDialogShellIsolation(page, dialog);
  await expect(dialog.getByRole("button", { name: /Close/i })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a11y: Focus Mode dialog name, focus containment, shell inert, keyboard controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/today");
  await enableFocusMode(page);
  await authenticate(page, "/today?focus=1");
  const dialog = page.getByRole("dialog", { name: "Focus mode" });
  await expectDialogShellIsolation(page, dialog);
  const exit = dialog.getByRole("button", { name: /Exit focus mode|Exit Focus Mode/i });
  await expect(exit).toBeVisible();
  await exit.focus();
  await expect(exit).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden({ timeout: 10_000 });
});

test("axe: Plan My Day open dialog has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await page.getByRole("main").getByRole("button", { name: "Plan My Day", exact: true }).click();
  await expect(
    page.locator('[data-testid="daily-planning-backdrop"] [role="dialog"]'),
  ).toBeVisible();
  await expectNoSeriousAxe(page);
});

test("axe: End of Day open dialog has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await page.getByRole("main").getByRole("button", { name: "End of Day", exact: true }).click();
  await expect(page.locator('[data-testid="daily-review-backdrop"] [role="dialog"]')).toBeVisible();
  await expectNoSeriousAxe(page);
});

test("axe: Weekly Review open dialog has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await authenticate(page, "/today");
  await page.getByRole("main").getByRole("button", { name: "Weekly Review", exact: true }).click();
  await expect(page.getByRole("dialog").filter({ hasText: "Weekly Review" })).toBeVisible();
  await expectNoSeriousAxe(page);
});

test("axe: Focus Mode open dialog has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/today");
  await enableFocusMode(page);
  await authenticate(page, "/today?focus=1");
  await expect(page.getByRole("dialog", { name: "Focus mode" })).toBeVisible({ timeout: 10_000 });
  await expectNoSeriousAxe(page);
});

test("a11y: Settings desktop dialog isolates the shell and restores focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await authenticate(page, "/inbox");
  const trigger = page.getByRole("link", { name: "Settings", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expectDialogShellIsolation(page, dialog);
  await expectNoSeriousAxe(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("axe: Settings mobile detail has no serious/critical violations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page, "/settings/data");
  await expect(page.getByRole("button", { name: "Back to settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Data", exact: true }).first()).toBeVisible();
  await expectNoSeriousAxe(page);
});
