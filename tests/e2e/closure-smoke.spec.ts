import { test, expect } from "@playwright/test";
import { createTaskViaApi, setupPage, setAppSettingViaApi } from "./helpers.js";

test.describe("9+ closure smoke", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await setAppSettingViaApi(page, "feature_chords", "true");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
  });

  test.afterEach(async ({ page }) => {
    await setAppSettingViaApi(page, "feature_chords", "false");
  });

  test("covers command palette, search, and keyboard navigation", async ({ page }) => {
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByPlaceholder("Type a command...")).toBeFocused();
    await page.keyboard.press("Escape");

    await createTaskViaApi(page, "Closure smoke searchable task");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await page.keyboard.press("Control+f");
    await expect(page.getByRole("dialog", { name: "Search tasks" })).toBeVisible({ timeout: 5000 });
    await page.getByPlaceholder("Search tasks...").fill("searchable");
    await expect(page.getByText("Closure smoke searchable task").first()).toBeVisible({
      timeout: 5000,
    });
    await page.keyboard.press("Escape");

    await page.keyboard.press("g");
    await page.keyboard.press("t");
    await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible({
      timeout: 5000,
    });
    await page.keyboard.press("g");
    await page.keyboard.press("i");
    await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible({
      timeout: 5000,
    });
  });

  test("covers settings tabs and dialog-heavy task detail flow", async ({ page }) => {
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole("button", { name: "Essentials", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Appearance" }).first()).toBeVisible();
    await page.getByLabel("Close settings").click();

    await createTaskViaApi(page, "Closure smoke detail task");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
    await page
      .getByRole("button", { name: /^Task: Closure smoke detail task$/ })
      .first()
      .click();
    await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible({
      timeout: 5000,
    });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Task details" })).not.toBeVisible({
      timeout: 5000,
    });
  });
});
