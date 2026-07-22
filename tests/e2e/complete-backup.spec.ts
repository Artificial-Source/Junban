import { test, expect } from "@playwright/test";
import { setAppSettingViaApi, setupPage } from "./helpers.js";

test.describe("Complete backup Settings UX", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("separates Task transfer from Complete backup with disclosures and controls", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible({
      timeout: 10_000,
    });

    await page.getByRole("button", { name: "Data", exact: true }).click();

    // Two visually separate section headings
    await expect(page.getByRole("heading", { name: "Task transfer" })).toBeVisible({
      timeout: 5_000,
    });
    await expect(page.getByRole("heading", { name: "Complete backup" })).toBeVisible();

    // Task transfer copy clarifies it is not a full backup
    await expect(page.getByText(/transfers task records only/i)).toBeVisible();
    await expect(page.getByText(/does not back up or restore all Junban data/i)).toBeVisible();

    // Projection disclosures
    await expect(page.getByText(/Excludes host API token/i)).toBeVisible();
    await expect(page.getByText(/Claimed reminders are normalized/i)).toBeVisible();
    await expect(page.getByText(/sensitive and may include task content/i)).toBeVisible();
    await expect(page.getByText(/enc:v2/i)).toBeVisible();

    // Download and Restore controls
    await expect(page.getByRole("button", { name: "Download complete backup" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore complete backup" })).toBeVisible();

    // Existing export/import controls remain under Task transfer
    await expect(page.getByRole("button", { name: "Export JSON" })).toBeVisible();
    await expect(page.getByText("Choose File")).toBeVisible();
  });

  test("refuses files exceeding 256 MiB before reading", async ({ page }) => {
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole("button", { name: "Data", exact: true }).click();

    const restoreButton = page.getByRole("button", { name: "Restore complete backup" });
    await expect(restoreButton).toBeVisible({ timeout: 5_000 });

    // Inject one synthetic file whose reported size exceeds the limit before
    // its single change event, avoiding a real 256 MiB allocation.
    await page.evaluate(() => {
      const input = document.querySelector(
        'input[type="file"][accept=".json,application/json"]',
      ) as HTMLInputElement;
      const oversized = new File(["{}"], "big.json", { type: "application/json" });
      Object.defineProperty(oversized, "size", { value: 256 * 1024 * 1024 + 1 });
      const transfer = new DataTransfer();
      transfer.items.add(oversized);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await expect(page.getByText(/exceeds the 256 MiB limit/i)).toBeVisible({ timeout: 5_000 });
    await expect(
      page.getByRole("dialog", { name: "Confirm complete backup restore" }),
    ).not.toBeVisible();
  });

  test("keyboard-reachable Restore complete backup on Welcome without completing onboarding", async ({
    page,
  }) => {
    await setAppSettingViaApi(page, "onboarding_completed", "false");
    await page.reload();

    await expect(page.getByText("Welcome to Junban")).toBeVisible({ timeout: 10_000 });

    const restoreAction = page.getByRole("button", { name: "Restore complete backup" });
    await expect(restoreAction).toBeVisible();

    // Welcome initially focuses Get Started; one Tab reaches restore.
    await page.keyboard.press("Tab");
    await expect(restoreAction).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore complete backup" })).toBeFocused();
    const completion = await page.request.get("/api/settings/onboarding_completed");
    expect(completion.ok()).toBe(true);
    await expect(completion.json()).resolves.toEqual({ value: "false" });
  });
});
