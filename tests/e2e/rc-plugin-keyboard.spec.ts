import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AppSettingsResponse } from "../../src/ui/api/types";
import { appUrlWithToken, startServer } from "./fixtures";

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 20 && !(await target.evaluate((el) => el.matches(":focus"))); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test.use({ viewport: { width: 390, height: 844 } });

test("mobile plugin detail keeps keyboard focus on its own controls", async ({ page }) => {
  const server = await startServer({ seed: false });
  try {
    const settingsUrl = `${server.baseUrl}/api/v1/settings`;
    const headers = { Authorization: `Bearer ${server.token}`, Origin: server.baseUrl };
    const response = await page.request.get(settingsUrl, { headers });
    expect(response.ok()).toBe(true);
    const settings: AppSettingsResponse = await response.json();
    const saved = await page.request.patch(settingsUrl, {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: { appearance: { ...settings.appearance, theme: "nord" } },
    });
    expect(saved.ok()).toBe(true);

    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/plugins"));
    await expect(page.locator("html")).toHaveClass(/\bnord\b/);
    const browse = page.getByRole("button", { name: "Browse Community Plugins" });
    await tabTo(page, browse);
    await page.keyboard.press("Enter");
    const list = page.getByRole("dialog", { name: "Community Plugins", exact: true });
    const pomodoro = list.getByRole("button", { name: /^Pomodoro Timer/ });
    await tabTo(page, pomodoro);
    await page.keyboard.press("Enter");

    const detail = page.getByRole("dialog", { name: "Pomodoro Timer", exact: true });
    const back = detail.getByRole("button", { name: "Back to plugin list" });
    const install = detail.getByRole("button", { name: "Install", exact: true });
    await expect(install).toBeEnabled();
    await expect(back).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(install).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(back).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(install).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(back).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(browse).toBeFocused();
  } finally {
    await server.cleanup();
  }
});

test("desktop install keeps keyboard focus through permission review", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
  const server = await startServer({ seed: false });
  try {
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/plugins"));
    await tabTo(page, page.getByRole("button", { name: "Browse Community Plugins" }));
    await page.keyboard.press("Enter");
    const browser = page.getByRole("dialog", { name: "Community Plugins", exact: true });
    await tabTo(page, browser.getByRole("button", { name: /^Pomodoro Timer/ }));
    await page.keyboard.press("Enter");
    await tabTo(page, browser.getByRole("button", { name: "Install", exact: true }));
    await page.keyboard.press("Enter");

    const review = browser.getByRole("button", { name: "Review permissions" });
    await expect(review).toBeEnabled();
    await expect(review).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(browser.getByRole("button", { name: "Close community plugins" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(review).toBeFocused();
    await page.keyboard.press("Enter");
    const permissions = page.getByRole("dialog", { name: "Plugin Permissions" });
    await expect(permissions.getByRole("button", { name: "Cancel" })).toBeFocused();
  } finally {
    await server.cleanup();
  }
});
