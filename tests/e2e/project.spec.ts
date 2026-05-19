import { test, expect } from "@playwright/test";
import {
  clickSidebarItemAndWait,
  setupPage,
  createProjectViaApi,
  createTaskViaApi,
  completeTaskViaApi,
} from "./helpers.js";

test.describe("Project view", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("create project via modal", async ({ page }) => {
    // Click the add project button in sidebar
    const newProjectButton = page.getByRole("button", { name: "New project" });
    const nameInput = page.getByPlaceholder("My project");
    await expect(newProjectButton).toBeVisible({ timeout: 10000 });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await newProjectButton.click();
      if (await nameInput.isVisible({ timeout: 1500 }).catch(() => false)) break;
    }

    // Fill in the project name
    await expect(nameInput).toBeVisible({ timeout: 5000 });
    await nameInput.fill("Test Project");
    await page.getByRole("button", { name: "Add", exact: true }).click();

    // Project should appear in sidebar
    await expect(page.getByText("Test Project").first()).toBeVisible({ timeout: 5000 });
  });

  test("project shows in sidebar", async ({ page }) => {
    await createProjectViaApi(page, "Sidebar Project");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await expect(page.getByRole("button", { name: /^Sidebar Project/ })).toBeVisible();
  });

  test("add tasks to project", async ({ page }) => {
    const project = await createProjectViaApi(page, "Task Project");
    await createTaskViaApi(page, "Project task 1", { projectId: project.id });
    await createTaskViaApi(page, "Project task 2", { projectId: project.id });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    // Navigate to the project
    await clickSidebarItemAndWait(
      page.getByRole("button", { name: /^Task Project/ }),
      page.getByRole("heading", { name: "Task Project", level: 1 }),
    );

    await expect(page.getByText("Project task 1")).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("Project task 2")).toBeVisible();
  });

  test("shows task count", async ({ page }) => {
    const project = await createProjectViaApi(page, "Count Project");
    await createTaskViaApi(page, "Count 1", { projectId: project.id });
    await createTaskViaApi(page, "Count 2", { projectId: project.id });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await clickSidebarItemAndWait(
      page.getByRole("button", { name: /^Count Project/ }),
      page.getByRole("heading", { name: "Count Project", level: 1 }),
    );

    await expect(page.getByText("2 tasks")).toBeVisible({ timeout: 5000 });
  });

  test("shows completion ring", async ({ page }) => {
    const project = await createProjectViaApi(page, "Ring Project");
    const task1 = await createTaskViaApi(page, "Ring task 1", { projectId: project.id });
    await createTaskViaApi(page, "Ring task 2", { projectId: project.id });
    await completeTaskViaApi(page, task1.id);

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    await clickSidebarItemAndWait(
      page.getByRole("button", { name: /^Ring Project/ }),
      page.getByRole("heading", { name: "Ring Project", level: 1 }),
    );

    // Completion ring should show (SVG circle element)
    await expect(page.locator("svg circle").first()).toBeVisible({ timeout: 5000 });
    // Should show "1/2" completion text
    await expect(page.getByText("1/2").first()).toBeVisible();
  });

  test("empty project shows empty state", async ({ page }) => {
    await createProjectViaApi(page, "Empty Project");
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    // Navigate to the empty project
    await clickSidebarItemAndWait(
      page.getByRole("button", { name: /^Empty Project/ }),
      page.getByRole("heading", { name: "Empty Project", level: 1 }),
    );

    // Should show "0 tasks" or an empty state message
    await expect(page.getByText("0 tasks")).toBeVisible({ timeout: 5000 });
  });

  test("project tasks not shown in Inbox", async ({ page }) => {
    const project = await createProjectViaApi(page, "Isolated Project");
    await createTaskViaApi(page, "Inbox task");
    await createTaskViaApi(page, "Hidden from inbox", { projectId: project.id });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });

    // Inbox should show the inbox task but not the project task
    await expect(page.getByText("Inbox task")).toBeVisible({ timeout: 5000 });
    await expect(page.getByText("Hidden from inbox")).not.toBeVisible();
  });
});
