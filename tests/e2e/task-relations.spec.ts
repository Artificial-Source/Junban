import { test, expect } from "@playwright/test";
import { setupPage, createTaskViaApi, addRelationViaApi, openTaskDetail } from "./helpers.js";

test.describe("Task Relations (V2-15)", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("add blocks relation in task detail", async ({ page }) => {
    await createTaskViaApi(page, "Task Alpha");
    await createTaskViaApi(page, "Task Beta");

    await page.reload();
    await openTaskDetail(page, "Task Alpha");

    // Click "Add relation"
    await page.getByText("Add relation").click();

    // Search for Task Beta
    const searchInput = page.getByPlaceholder("Search tasks to link...");
    await searchInput.fill("Beta");

    // Select Task Beta from the named relation result.
    const details = page.getByRole("dialog", { name: "Task details" });
    await details.getByRole("button", { name: "Add blocks relation to Task Beta" }).click();

    // Assert "Blocks" section shows Task Beta
    await expect(details.getByText("Blocks")).toBeVisible();
    await expect(details.getByRole("button", { name: "Task Beta", exact: true })).toBeVisible();
  });

  test("blocked task shows badge", async ({ page }) => {
    const taskA = await createTaskViaApi(page, "Blocker Task");
    const taskB = await createTaskViaApi(page, "Blocked Task");

    await addRelationViaApi(page, taskA.id, taskB.id);
    await page.reload();

    // Navigate to Inbox and check for Blocked badge
    await expect(page.getByText("Blocked").first()).toBeVisible({ timeout: 5000 });
  });

  test("remove relation", async ({ page }) => {
    const taskA = await createTaskViaApi(page, "Remover Task");
    const taskB = await createTaskViaApi(page, "Removed Relation");

    await addRelationViaApi(page, taskA.id, taskB.id);
    await page.reload();

    await openTaskDetail(page, "Remover Task");

    // Assert relation is shown
    await expect(page.getByText("Blocks").first()).toBeVisible();

    // Click the task-named remove control.
    const details = page.getByRole("dialog", { name: "Task details" });
    await details
      .getByRole("button", { name: "Remove blocks relation to Removed Relation" })
      .click();

    // Assert relation is gone
    await expect(
      details.getByRole("button", { name: "Removed Relation", exact: true }),
    ).not.toBeVisible();
  });

  test("cycle prevention returns 409 conflict", async ({ page }) => {
    const taskA = await createTaskViaApi(page, "Cycle A");
    const taskB = await createTaskViaApi(page, "Cycle B");

    // Create A blocks B
    await addRelationViaApi(page, taskA.id, taskB.id);

    // Attempt B blocks A — cycles are canonical conflicts.
    const response = await page.request.post(`/api/tasks/${taskB.id}/relations`, {
      data: { relatedTaskId: taskA.id, type: "blocks" },
    });

    expect(response.status()).toBe(409);
    const body = await response.json();
    expect(body.error).toContain("cycle");
    expect(body.code).toBe("CONFLICT");
  });
});
