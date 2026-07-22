import { test, expect } from "@playwright/test";
import { setupPage } from "./helpers.js";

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

    // Set a file with a size property exceeding the limit via the hidden input
    const fileInput = restoreButton.locator("xpath=ancestor::div//input[@type='file']");
    await fileInput.setInputFiles({
      name: "big.json",
      mimeType: "application/json",
      buffer: Buffer.alloc(1),
    });

    // Inject a size override so the browser reports > 256 MiB without allocating it
    await page.evaluate(() => {
      const input = document.querySelector(
        'input[type="file"][accept=".json,application/json"]',
      ) as HTMLInputElement;
      if (input && input.files?.[0]) {
        Object.defineProperty(input.files[0], "size", { value: 256 * 1024 * 1024 + 1 });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    await expect(page.getByText(/exceeds the 256 MiB limit/i)).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });

  test("keyboard-reachable Restore complete backup on Welcome without completing onboarding", async ({
    browser,
  }) => {
    // Use a fresh context with no onboarding completion
    const freshContext = await browser.newContext({
      extraHTTPHeaders: { Authorization: "Bearer junban-explicit-e2e-token" },
    });
    const freshPage = await freshContext.newPage();
    await freshPage.goto("http://localhost:5173");

    await expect(freshPage.getByText("Welcome to Junban")).toBeVisible({ timeout: 10_000 });

    const restoreAction = freshPage.getByRole("button", { name: "Restore complete backup" });
    await expect(restoreAction).toBeVisible();

    // Keyboard-reachable: tab from Get Started to the restore action
    await freshPage.keyboard.press("Tab");
    await expect(restoreAction).toBeFocused();

    await freshContext.close();
  });
});
