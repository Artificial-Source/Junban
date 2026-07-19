import { test, expect } from "@playwright/test";
import { expectNoUnexpectedAxeViolations } from "./accessibility.js";
import {
  setupPage,
  createTaskViaApi,
  completeTaskViaApi,
  navigateTo,
  localDateKey,
} from "./helpers.js";

test.describe("Daily Review Modal", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("End of Day button visible", async ({ page }) => {
    await navigateTo(page, "Today");
    await expect(page.getByRole("button", { name: "End of Day" })).toBeVisible();
  });

  test("shows completed tasks", async ({ page }) => {
    const today = localDateKey();

    const task = await createTaskViaApi(page, "Finished review task", { dueDate: today });
    await completeTaskViaApi(page, task.id);

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "End of Day" }).click();

    // Step 0: Today's Wins should show the completed task
    await expect(page.getByText("Today's Wins")).toBeVisible();
    await expect(page.getByText("Finished review task")).toBeVisible({ timeout: 5000 });
  });

  test("navigate through all steps", async ({ page }) => {
    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "End of Day" }).click();

    // Step 0: Today's Wins
    await expect(page.getByText("Today's Wins")).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();

    // Step 1: Carried Over
    await expect(page.getByText("Carried Over")).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();

    // Step 2: Tomorrow Preview
    await expect(page.getByText("Tomorrow Preview")).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();

    // Step 3: Done!
    await expect(page.getByText("Done!")).toBeVisible();
    await page.getByRole("button", { name: "End My Day" }).click();

    // Modal should close
    await expect(page.getByText("Done!")).not.toBeVisible();
  });

  test("carry over to tomorrow", async ({ page }) => {
    const today = localDateKey();

    await createTaskViaApi(page, "Carry me over", { dueDate: today });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "End of Day" }).click();

    // Navigate to Carried Over step
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("Carried Over")).toBeVisible();

    // Click Move to Tomorrow
    await page.getByRole("button", { name: /Move to Tomorrow/i }).click();

    // Navigate to Upcoming to verify the task was moved
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
    await navigateTo(page, "Upcoming");

    await expect(page.getByText("Carry me over")).toBeVisible({ timeout: 5000 });
  });

  test("modal exposes dialog semantics, initial focus, and focus trap", async ({ page }) => {
    await navigateTo(page, "Today");
    const opener = page.getByRole("button", { name: "End of Day" });
    await opener.click();

    const dialog = page.getByRole("dialog", { name: "Today's Wins" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");

    const next = page.getByRole("button", { name: "Next" });
    await expect(next).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Skip" }).first()).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  });

  test("closes on Escape and restores focus to the trigger", async ({ page }) => {
    await navigateTo(page, "Today");
    const opener = page.getByRole("button", { name: "End of Day" });
    await opener.click();

    const dialog = page.getByRole("dialog", { name: "Today's Wins" });
    await expect(dialog).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(opener).toBeFocused();
  });

  test("closes on backdrop click", async ({ page }) => {
    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "End of Day" }).click();

    const dialog = page.getByRole("dialog", { name: "Today's Wins" });
    await expect(dialog).toBeVisible();

    const backdrop = page.locator('[data-testid="daily-review-backdrop"]');
    const backdropBox = await backdrop.boundingBox();
    expect(backdropBox).not.toBeNull();
    await backdrop.click({ position: { x: backdropBox!.width - 4, y: 4 } });
    await expect(dialog).not.toBeVisible();
  });

  test("sidebar settings clicks resolve to the backdrop and cannot dismiss a pending review", async ({
    page,
  }) => {
    const task = await createTaskViaApi(page, "Sidebar review guard", { dueDate: localDateKey() });
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
    await navigateTo(page, "Today");

    const opener = page.getByRole("button", { name: "End of Day" });
    const settings = page
      .getByRole("complementary", { name: "Main navigation" })
      .getByRole("button", { name: "Settings", exact: true });
    const settingsBox = await settings.boundingBox();
    expect(settingsBox).not.toBeNull();
    const sidebarPoint = {
      x: settingsBox!.x + settingsBox!.width / 2,
      y: settingsBox!.y + settingsBox!.height / 2,
    };

    await opener.click();
    const dialog = page.getByTestId("daily-review-backdrop").getByRole("dialog");
    await expect(dialog).toHaveAccessibleName("Today's Wins");
    await expect
      .poll(() =>
        page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-testid]")?.dataset.testid,
          sidebarPoint,
        ),
      )
      .toBe("daily-review-backdrop");

    await page.mouse.click(sidebarPoint.x, sidebarPoint.y);
    await expect(dialog).not.toBeVisible();
    await expect(opener).toBeFocused();
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);

    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    await page.route(`**/api/tasks/${task.id}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      await requestGate;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Delayed review failure", retryable: true }),
      });
    });

    await opener.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Next" }).click();
    await dialog.getByRole("button", { name: "Move to Tomorrow" }).click();
    await expect(dialog).toHaveAttribute("aria-busy", "true");
    await page.mouse.click(sidebarPoint.x, sidebarPoint.y);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("alert")).toContainText("Save in progress");
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);

    releaseRequest();
    await expect(dialog.getByRole("alert")).toContainText("Delayed review failure");
    await page.unroute(`**/api/tasks/${task.id}`);
  });

  test("modal passes axe accessibility scan", async ({ page }, testInfo) => {
    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "End of Day" }).click();
    await expect(page.getByRole("dialog", { name: "Today's Wins" })).toBeVisible();

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "daily-review-modal",
      include: "[data-testid='daily-review-backdrop']",
    });
  });
});
