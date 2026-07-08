import { test, expect } from "@playwright/test";
import { setupPage, createTaskViaApi, navigateTo, localDateKeyOffset } from "./helpers.js";

test.describe("Upcoming view", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("tasks grouped by date", async ({ page }) => {
    await createTaskViaApi(page, "Tomorrow task", { dueDate: localDateKeyOffset(1) });
    await createTaskViaApi(page, "Day after task", { dueDate: localDateKeyOffset(2) });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Upcoming");

    await expect(page.getByText("Tomorrow task")).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("Day after task")).toBeVisible();
  });

  test("shows overdue tasks", async ({ page }) => {
    await createTaskViaApi(page, "Overdue upcoming", {
      dueDate: localDateKeyOffset(-1),
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Upcoming");

    await expect(page.getByText("Overdue upcoming")).toBeVisible({ timeout: 5000 });
  });

  test("empty state when no upcoming tasks", async ({ page }) => {
    await navigateTo(page, "Upcoming");

    await expect(page.getByText("No upcoming tasks")).toBeVisible({ timeout: 5000 });
  });

  test("displays task count", async ({ page }) => {
    const tomorrow = localDateKeyOffset(1);

    await createTaskViaApi(page, "Upcoming 1", { dueDate: tomorrow });
    await createTaskViaApi(page, "Upcoming 2", { dueDate: tomorrow });
    await createTaskViaApi(page, "Upcoming 3", { dueDate: tomorrow });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Upcoming");

    await expect(page.getByText("3 tasks")).toBeVisible({ timeout: 5000 });
  });
});
