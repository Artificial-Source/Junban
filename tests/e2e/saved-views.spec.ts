import { test, expect } from "@playwright/test";
import { setupPage, createTaskViaApi, navigateTo, setAppSettingViaApi } from "./helpers.js";

test.describe("Saved views / filters", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await setAppSettingViaApi(page, "feature_filters_labels", "true");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
  });

  test.afterEach(async ({ page }) => {
    await setAppSettingViaApi(page, "feature_filters_labels", "false");
  });

  test("create a saved filter", async ({ page }) => {
    await navigateTo(page, "Filters & Labels");

    // Click the "Add filter" button
    await page.getByRole("button", { name: /Add filter/i }).click();

    // Fill in the filter name and query
    await page.getByPlaceholder(/name/i).fill("Urgent");
    await page.getByPlaceholder(/query/i).fill("p1");

    // Save the filter (button text is "Add")
    await page.getByRole("button", { name: "Add", exact: true }).click();

    // The acknowledged filter appears in both management and navigation, is
    // announced, and becomes the deterministic keyboard destination.
    const main = page.locator("#main-content");
    const destination = main.getByRole("button", { name: 'Open filter "Urgent" (p1)' });
    await expect(destination).toBeVisible();
    await expect(destination).toBeFocused();
    await expect(main.getByRole("status")).toHaveText('Added filter "Urgent".');
    await expect(
      page
        .locator("aside[aria-label='Main navigation']")
        .first()
        .getByRole("button", { name: "Urgent" }),
    ).toBeVisible();
  });

  test("saved filter in sidebar", async ({ page }) => {
    // Create a filter via the API settings directly
    await page.request.put("/api/settings/saved_filters", {
      data: {
        value: JSON.stringify([{ id: "test-filter-1", name: "My P1 Tasks", query: "p1" }]),
      },
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    // Check sidebar has "My Views" section and the filter name (use first() for desktop sidebar)
    const sidebar = page.locator("aside[aria-label='Main navigation']").first();
    await expect(sidebar.getByText("My Views")).toBeVisible({ timeout: 5000 });
    await expect(sidebar.getByText("My P1 Tasks")).toBeVisible();
  });

  test("deletion synchronizes Filters & Labels with My Views only after persistence", async ({
    page,
  }) => {
    await setAppSettingViaApi(
      page,
      "saved_filters",
      JSON.stringify([{ id: "shared-filter", name: "Shared filter", query: "p1" }]),
    );
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
    await navigateTo(page, "Filters & Labels");

    const main = page.locator("#main-content");
    const sidebar = page.locator("aside[aria-label='Main navigation']").first();
    const deleteFilter = main.getByRole("button", { name: 'Delete filter "Shared filter"' });
    await expect(
      main.getByRole("button", { name: 'Open filter "Shared filter" (p1)' }),
    ).toBeVisible();
    await expect(sidebar.getByRole("button", { name: "Shared filter" })).toBeVisible();

    await page.route("**/api/settings/saved_filters", async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "delete unavailable", code: "INTERNAL_ERROR" }),
      });
    });

    await deleteFilter.focus();
    await deleteFilter.press("Space");
    await expect(main.getByRole("alert")).toContainText('Filter "Shared filter" was not deleted');
    await expect(
      main.getByRole("button", { name: 'Open filter "Shared filter" (p1)' }),
    ).toBeVisible();
    await expect(sidebar.getByRole("button", { name: "Shared filter" })).toBeVisible();
    await expect(deleteFilter).toBeFocused();

    await page.unroute("**/api/settings/saved_filters");
    await main.getByRole("button", { name: 'Retry deleting filter "Shared filter"' }).click();
    await expect(
      main.getByRole("button", { name: 'Open filter "Shared filter" (p1)' }),
    ).toHaveCount(0);
    await expect(sidebar.getByRole("button", { name: "Shared filter" })).toHaveCount(0);
    await expect(sidebar.getByRole("button", { name: "My Views" })).toHaveCount(0);
    await expect(main.getByRole("button", { name: "Add filter" })).toBeFocused();
  });

  test("click filter navigates to filtered view", async ({ page }) => {
    // Create a task with priority 1
    await createTaskViaApi(page, "Critical priority task", { priority: 1 });
    await createTaskViaApi(page, "Low priority task", { priority: 4 });

    // Create a saved filter
    await page.request.put("/api/settings/saved_filters", {
      data: {
        value: JSON.stringify([{ id: "sidebar-filter", name: "P1 Filter", query: "p1" }]),
      },
    });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    // Click the filter in the sidebar (use first() for desktop sidebar)
    const sidebar = page.locator("aside[aria-label='Main navigation']").first();
    await sidebar.getByText("P1 Filter").click();

    // URL should contain /filter/
    await expect(page).toHaveURL(/#\/filter\//);

    // The filtered view should show the matching task
    await expect(page.getByText("Critical priority task")).toBeVisible({ timeout: 5000 });
  });

  test("persists across reload", async ({ page }) => {
    await navigateTo(page, "Filters & Labels");

    // Click the "Add filter" button
    await page.getByRole("button", { name: /Add filter/i }).click();

    // Fill in and save
    await page.getByPlaceholder(/name/i).fill("Persisted Filter");
    await page.getByPlaceholder(/query/i).fill("due today");
    await page.getByRole("button", { name: "Add", exact: true }).click();

    // Verify in the main content area (avoid sidebar duplicates)
    await expect(page.getByText("Persisted Filter").first()).toBeVisible();

    // Reload
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await navigateTo(page, "Filters & Labels");

    // Still there
    await expect(page.getByText("Persisted Filter").first()).toBeVisible({ timeout: 5000 });
  });
});
