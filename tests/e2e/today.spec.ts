import { test, expect } from "@playwright/test";
import {
  setupPage,
  createTaskViaApi,
  navigateTo,
  localDateKey,
  localDateKeyOffset,
} from "./helpers.js";

test.describe("Today view", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("shows today's tasks", async ({ page }) => {
    const today = localDateKey();
    await createTaskViaApi(page, "Today task A", { dueDate: today });
    await createTaskViaApi(page, "Today task B", { dueDate: today });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");

    await expect(page.getByText("Today task A")).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("Today task B")).toBeVisible();
  });

  test("shows overdue tasks", async ({ page }) => {
    await createTaskViaApi(page, "Overdue task", {
      dueDate: localDateKeyOffset(-1),
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");

    await expect(page.getByText("Overdue task", { exact: true })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/overdue/i).first()).toBeVisible();
  });

  test("shows task count", async ({ page }) => {
    const today = localDateKey();
    await createTaskViaApi(page, "Count task 1", { dueDate: today });
    await createTaskViaApi(page, "Count task 2", { dueDate: today });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");

    await expect(page.getByText("2 tasks")).toBeVisible({ timeout: 5000 });
  });

  test("shows Today header", async ({ page }) => {
    const today = localDateKey();
    await createTaskViaApi(page, "Header test", { dueDate: today });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");

    await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible({
      timeout: 5000,
    });
  });

  test("new task created in Today defaults to today", async ({ page }) => {
    await navigateTo(page, "Today");

    const input = page.getByPlaceholder(/Add a task/i);
    await input.click();
    await input.fill("Quick errand soon");
    await input.press("Enter");

    await expect(
      page.getByRole("button", { name: "Task: Quick errand soon", exact: true }),
    ).toBeVisible({ timeout: 5000 });
  });
});

test.describe("Today browser-local timezone boundary", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("classifies a UTC-midnight instant as Los Angeles Today, not Upcoming", async ({ page }) => {
    await createTaskViaApi(page, "Los Angeles boundary task", {
      dueDate: "2025-06-19T00:00:00Z",
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
    await navigateTo(page, "Today");
    await expect(page.getByText("Los Angeles boundary task", { exact: true })).toBeVisible();

    await navigateTo(page, "Upcoming");
    await expect(page.getByText("Los Angeles boundary task", { exact: true })).toHaveCount(0);
  });
});
