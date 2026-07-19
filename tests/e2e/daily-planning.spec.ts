import { test, expect } from "@playwright/test";
import { expectNoUnexpectedAxeViolations } from "./accessibility.js";
import { setupPage, createTaskViaApi, navigateTo, localDateKeyOffset } from "./helpers.js";

test.describe("Daily Planning Modal", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("Plan My Day button visible in Today view", async ({ page }) => {
    await navigateTo(page, "Today");
    await expect(page.getByRole("button", { name: "Plan My Day" })).toBeVisible();
  });

  test("opens modal with overdue step", async ({ page }) => {
    await createTaskViaApi(page, "Overdue planning task", {
      dueDate: localDateKeyOffset(-1),
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "Plan My Day" }).click();

    // Modal should be visible with the overdue task
    await expect(page.getByText("Review Overdue")).toBeVisible();
    // Task appears in both the task list and the modal — use first() to avoid strict mode
    await expect(page.getByText("Overdue planning task").first()).toBeVisible();
  });

  test("navigate through all steps", async ({ page }) => {
    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "Plan My Day" }).click();

    // Step 0: Review Overdue
    await expect(page.getByText("Review Overdue")).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();

    // Step 1: Today's Focus
    await expect(page.getByText("Today's Focus")).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();

    // Step 2: Time Budget
    await expect(page.getByText("Time Budget")).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();

    // Step 3: Ready!
    await expect(page.getByText("Ready!")).toBeVisible();
    await page.getByRole("button", { name: "Start My Day" }).click();

    // Modal should close
    await expect(page.getByText("Ready!")).not.toBeVisible();
  });

  test("reschedule overdue task", async ({ page }) => {
    await createTaskViaApi(page, "Rescue this task", {
      dueDate: localDateKeyOffset(-1),
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "Plan My Day" }).click();

    // Wait for modal + overdue step
    await expect(page.getByText("Review Overdue")).toBeVisible();
    // Task appears in both the task list and the modal — use first() to avoid strict mode
    await expect(page.getByText("Rescue this task").first()).toBeVisible();

    // Click reschedule on the overdue task (in the modal, the button says "Reschedule to today")
    await page.getByRole("button", { name: "Reschedule to today" }).click();

    // Reload and verify the task is now in the Today section
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
    await navigateTo(page, "Today");

    await expect(page.getByText("Rescue this task")).toBeVisible({ timeout: 5000 });
  });

  test("modal exposes dialog semantics, initial focus, and focus trap", async ({ page }) => {
    await navigateTo(page, "Today");
    const opener = page.getByRole("button", { name: "Plan My Day" });
    await opener.click();

    const dialog = page.getByRole("dialog", { name: "Review Overdue" });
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
    const opener = page.getByRole("button", { name: "Plan My Day" });
    await opener.click();

    const dialog = page.getByRole("dialog", { name: "Review Overdue" });
    await expect(dialog).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(opener).toBeFocused();
  });

  test("closes on backdrop click", async ({ page }) => {
    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "Plan My Day" }).click();

    const dialog = page.getByRole("dialog", { name: "Review Overdue" });
    await expect(dialog).toBeVisible();

    const backdrop = page.locator('[data-testid="daily-planning-backdrop"]');
    const backdropBox = await backdrop.boundingBox();
    expect(backdropBox).not.toBeNull();
    await backdrop.click({ position: { x: backdropBox!.width - 4, y: 4 } });
    await expect(dialog).not.toBeVisible();
  });

  test("sidebar route clicks resolve to the backdrop and cannot dismiss a pending plan", async ({
    page,
  }) => {
    const overdue = await createTaskViaApi(page, "Sidebar planning guard", {
      dueDate: localDateKeyOffset(-1),
    });
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
    await navigateTo(page, "Today");

    const opener = page.getByRole("button", { name: "Plan My Day" });
    const inbox = page
      .getByRole("navigation", { name: "Views" })
      .getByRole("button", { name: /^Inbox(?:\s|$)/ })
      .first();
    const inboxBox = await inbox.boundingBox();
    expect(inboxBox).not.toBeNull();
    const sidebarPoint = {
      x: inboxBox!.x + inboxBox!.width / 2,
      y: inboxBox!.y + inboxBox!.height / 2,
    };

    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Review Overdue" });
    await expect(dialog).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-testid]")?.dataset.testid,
          sidebarPoint,
        ),
      )
      .toBe("daily-planning-backdrop");

    await page.mouse.click(sidebarPoint.x, sidebarPoint.y);
    await expect(dialog).not.toBeVisible();
    await expect(opener).toBeFocused();
    await expect(page).toHaveURL(/#\/today/);

    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    await page.route(`**/api/tasks/${overdue.id}`, async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      await requestGate;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Delayed planning failure", retryable: true }),
      });
    });

    await opener.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Reschedule to today" }).click();
    await expect(dialog).toHaveAttribute("aria-busy", "true");
    await page.mouse.click(sidebarPoint.x, sidebarPoint.y);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("alert")).toContainText("Save in progress");
    await expect(page).toHaveURL(/#\/today/);

    releaseRequest();
    await expect(dialog.getByRole("alert")).toContainText("Delayed planning failure");
    await page.unroute(`**/api/tasks/${overdue.id}`);
  });

  test("modal passes axe accessibility scan", async ({ page }, testInfo) => {
    await createTaskViaApi(page, "Overdue planning task", {
      dueDate: localDateKeyOffset(-1),
    });
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Today");
    await page.getByRole("button", { name: "Plan My Day" }).click();
    await expect(page.getByRole("dialog", { name: "Review Overdue" })).toBeVisible();

    await expectNoUnexpectedAxeViolations(page, testInfo, {
      name: "daily-planning-modal",
      include: "[data-testid='daily-planning-backdrop']",
    });
  });
});
