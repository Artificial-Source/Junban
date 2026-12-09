import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { components } from "../../src/ui/api/generated";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async () => {
  await server?.cleanup();
});

async function saveSettings(page: Page, patch: components["schemas"]["PatchSettingsRequest"]) {
  const saved = await page.request.patch(`${server.baseUrl}/api/v1/settings`, {
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      "Idempotency-Key": randomUUID(),
    },
    data: patch,
  });
  expect(saved.ok()).toBe(true);
}

test("Enter sets the custom repeat without saving the template", async ({ page }) => {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/templates"));
  await page.getByRole("button", { name: "New Template" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Watering schedule");
  await page.getByLabel("Title Template").fill("Water the seedlings");
  const repeat = page.getByRole("button", { name: "Repeat", exact: true });
  await repeat.click();
  const interval = page.getByRole("spinbutton", { name: "Custom recurrence interval" });
  await interval.fill("3");
  await interval.press("Enter");
  await expect(repeat).toHaveText("Every 3 days");
  await expect(repeat).toBeFocused();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Edit template Watering schedule" }).click();
  await expect(repeat).toHaveText("Every 3 days");
});

test("Inbox waits for saved key bindings before dispatching shortcuts", async ({ page }) => {
  const url = `${server.baseUrl}/api/v1/settings`;
  await saveSettings(page, { keyboard_shortcuts: [{ action: "next-task", chord: "cmd+j" }] });
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    await promise;
    await route.continue();
  });
  try {
    const catalog = page.waitForResponse(`${server.baseUrl}/api/v1/catalog`);
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
    expect((await catalog).ok()).toBe(true);
    await expect(page.getByText("Loading workspace…")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Inbox" })).toBeHidden();
    await expect(page.locator("body")).toBeFocused();
    await page.keyboard.press("j");
    await expect(page.locator("body")).toBeFocused();
  } finally {
    resolve();
  }
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.locator("[data-task-focus-control]").first()).toBeVisible();
  await page.keyboard.press("j");
  await expect(page.getByRole("main")).toBeFocused();
  await page.keyboard.press("Control+j");
  await expect(page.locator("[data-task-focus-control]").first()).toBeFocused();
});

for (const order of ["before Tab", "after Tab"] as const) {
  test(`Restore stays visible when the overdue nudge arrives ${order}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 240 });
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    const release = Promise.withResolvers<void>();
    if (order === "after Tab") {
      await page.route("**/api/v1/nudges", async (route) => {
        await release.promise;
        await route.continue();
      });
    }
    const nudge = page.getByRole("alert").filter({ hasText: "3 overdue tasks" });
    const restore = page.getByRole("button", { name: "Restore a backup…" });
    try {
      await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/data"));
      if (order === "before Tab") await expect(nudge).toBeInViewport({ ratio: 1 });
      await restore.waitFor();
      for (let i = 0; i < 20 && !(await restore.evaluate((el) => el.matches(":focus"))); i++) {
        await page.keyboard.press("Tab");
      }
      await expect(restore).toBeFocused();
      if (order === "after Tab") await expect(nudge).toHaveCount(0);
    } finally {
      release.resolve();
    }
    await expect(nudge).toBeInViewport({ ratio: 1 });
    await expect(restore).toBeFocused();
    await expect(restore).toBeInViewport({ ratio: 1 });
    const button = (await restore.boundingBox())!;
    const toast = (await nudge.boundingBox())!;
    expect(button.y + button.height <= toast.y || toast.y + toast.height <= button.y).toBe(true);
    expect(
      await restore.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    ).toBe(true);
    const image =
      order === "before Tab" ? "short-settings-nudge.png" : "short-settings-late-nudge.png";
    await expect(page).toHaveScreenshot(image, { animations: "disabled" });
  });
}

test("plugin glyph backgrounds follow the active theme", async ({ page }) => {
  const response = await page.request.get(`${server.baseUrl}/api/v1/settings`, {
    headers: { Authorization: `Bearer ${server.token}` },
  });
  const settings: components["schemas"]["AppSettingsResponse"] = await response.json();
  await saveSettings(page, { appearance: { ...settings.appearance, theme: "system" } });
  const names = ["reading-timer", "reading-log"];
  await page.route("**/api/v1/plugins/registry", async (route) => {
    const response = await route.fetch();
    const registry: components["schemas"]["RegistryListResponse"] = await response.json();
    await route.fulfill({
      response,
      json: {
        ...registry,
        entries: names.map((name) => ({ ...registry.entries[0], plugin_id: name, name })),
      },
    });
  });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/plugins"));
  await page.getByRole("button", { name: "Browse Community Plugins" }).click();
  for (const name of names) {
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const banner = page.getByTestId("plugin-detail").locator(":scope > div").first();
    const light = await banner.evaluate((el) => getComputedStyle(el).backgroundImage);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    expect(await banner.evaluate((el) => getComputedStyle(el).backgroundImage)).not.toBe(light);
  }
});
