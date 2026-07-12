import { test, expect } from "@playwright/test";
import {
  setupPage,
  createTaskViaApi,
  navigateTo,
  localDateKeyOffset,
  activateBuiltinPlugin,
  revokeBuiltinPlugin,
} from "./helpers.js";

test.describe("Eisenhower Matrix view", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await activateBuiltinPlugin(page, "matrix");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
  });

  test.afterEach(async ({ page }) => {
    await revokeBuiltinPlugin(page, "matrix");
  });

  test("renders 4 quadrants", async ({ page }) => {
    await navigateTo(page, "Matrix");

    await expect(page.getByText("Do First")).toBeVisible();
    await expect(page.getByText("Schedule")).toBeVisible();
    await expect(page.getByText("Delegate")).toBeVisible();
    await expect(page.getByText("Eliminate")).toBeVisible();
  });

  test("high priority overdue task in Q1", async ({ page }) => {
    await createTaskViaApi(page, "Urgent important task", {
      priority: 1,
      dueDate: localDateKeyOffset(-1),
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Matrix");

    // The task should be in Q1 (Do First quadrant) — find it near the "Do First" heading
    const q1 = page.getByText("Do First").locator("../..");
    await expect(q1.getByText("Urgent important task")).toBeVisible({ timeout: 5000 });
  });

  test("high priority future task in Q2", async ({ page }) => {
    await createTaskViaApi(page, "Important not urgent", {
      priority: 2,
      dueDate: localDateKeyOffset(7),
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Matrix");

    // The task should be in Q2 (Schedule quadrant) — find it near the "Schedule" heading
    const q2 = page.getByText("Schedule").locator("../..");
    await expect(q2.getByText("Important not urgent")).toBeVisible({ timeout: 5000 });
  });

  test("low priority overdue task in Q3", async ({ page }) => {
    await createTaskViaApi(page, "Urgent not important", {
      priority: 4,
      dueDate: localDateKeyOffset(-1),
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Matrix");

    // The task should be in Q3 (Delegate quadrant) — find it near the "Delegate" heading
    const q3 = page.getByText("Delegate").locator("../..");
    await expect(q3.getByText("Urgent not important")).toBeVisible({ timeout: 5000 });
  });

  test("disabling the extension hides its nav item", async ({ page }) => {
    await expect(page.getByRole("button", { name: "Matrix", exact: true })).toBeVisible();

    await revokeBuiltinPlugin(page, "matrix");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await expect(page.getByRole("button", { name: "Matrix", exact: true })).not.toBeVisible();
  });
});
