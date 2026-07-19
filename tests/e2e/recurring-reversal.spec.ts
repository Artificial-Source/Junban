import { test, expect, type Page } from "@playwright/test";
import { createTaskViaApi, E2E_TEST_NOW, setupPage } from "./helpers.js";

interface RecurringTaskRow {
  id: string;
  title: string;
  status: string;
  recurrenceSourceId?: string | null;
}

async function tasksWithTitle(page: Page, title: string): Promise<RecurringTaskRow[]> {
  const response = await page.request.get("/api/tasks");
  expect(response.ok()).toBe(true);
  const tasks = (await response.json()) as RecurringTaskRow[];
  return tasks.filter((task) => task.title === title);
}

test.describe("recurring completion reversal", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test("UI complete then immediate Mark incomplete exact-undoes generated ownership", async ({
    page,
  }) => {
    const title = "Exact recurring reversal";
    const source = (await createTaskViaApi(page, title, {
      dueDate: E2E_TEST_NOW.toISOString(),
      recurrence: "daily",
    })) as RecurringTaskRow;
    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: `Complete task: ${title}`, exact: true }).click();
    const markIncomplete = page.getByRole("button", {
      name: `Mark task incomplete: ${title}`,
      exact: true,
    });
    await expect(markIncomplete).toBeVisible({ timeout: 5_000 });
    await markIncomplete.click();
    await expect(markIncomplete).not.toBeVisible({ timeout: 5_000 });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole("button", { name: `Complete task: ${title}`, exact: true }),
    ).toHaveCount(1);

    expect(await tasksWithTitle(page, title)).toEqual([
      expect.objectContaining({
        id: source.id,
        status: "pending",
        recurrenceSourceId: null,
      }),
    ]);
  });

  test("reload without UI authority reopens only the source and preserves generated state", async ({
    page,
  }) => {
    const title = "Source-only recurring fallback";
    const source = (await createTaskViaApi(page, title, {
      dueDate: E2E_TEST_NOW.toISOString(),
      recurrence: "daily",
    })) as RecurringTaskRow;
    const completion = await page.request.post(`/api/tasks/${source.id}/complete`);
    expect(completion.ok()).toBe(true);

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10_000 });
    const markIncomplete = page.getByRole("button", {
      name: `Mark task incomplete: ${title}`,
      exact: true,
    });
    await expect(markIncomplete).toBeVisible({ timeout: 5_000 });
    await markIncomplete.click();
    await expect(markIncomplete).not.toBeVisible({ timeout: 5_000 });

    await page.reload();
    await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole("button", { name: `Complete task: ${title}`, exact: true }),
    ).toHaveCount(2);

    const tasks = await tasksWithTitle(page, title);
    expect(tasks).toHaveLength(2);
    expect(tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: source.id,
          status: "pending",
          recurrenceSourceId: null,
        }),
        expect.objectContaining({ status: "pending", recurrenceSourceId: source.id }),
      ]),
    );
  });
});
