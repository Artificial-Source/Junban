import { expect, test, type Page } from "@playwright/test";
import type { TaskListResponse } from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => {
  await server?.cleanup();
});

async function open(page: Page, path: string) {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, path));
}

async function tasks() {
  const response = await fetch(`${server.baseUrl}/api/v1/tasks`, {
    headers: { Authorization: `Bearer ${server.token}` },
  });
  expect(response.ok).toBe(true);
  const result: TaskListResponse = await response.json();
  return result.tasks;
}

test("Today shows defaults and one destination toast; Show preserves receipt Undo", async ({
  page,
}) => {
  await open(page, "/today");
  const main = page.getByRole("main");
  const input = main.getByRole("textbox", { name: "Task", exact: true });
  await input.fill("Take out recycling");
  await input.press("Enter");
  await expect(page.getByText("Task added", { exact: true })).toBeVisible();
  await expect(main.getByText("Take out recycling", { exact: true })).toBeVisible();

  await input.fill("Return library books tomorrow p2");
  await expect(main.getByRole("button", { name: /P2.*select p2/i })).toBeEnabled();
  await input.press("Enter");
  await expect(page.getByText(/^Added to Upcoming · /)).toHaveCount(1);
  await expect(page).toHaveURL(/\/today$/);
  await page.getByRole("link", { name: "Show", exact: true }).click();
  await expect(page).toHaveURL(/\/upcoming$/);
  await expect(main.getByText("Return library books", { exact: true })).toBeVisible();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await undo.last().click();
  await expect(main.getByText("Return library books", { exact: true })).toHaveCount(0);
  expect((await tasks()).map(({ title }) => title)).toEqual(["Take out recycling"]);
});

test("discarded tag and task replies replay the exact original key and resolved body", async ({
  page,
}) => {
  const calls: Array<{ path: string; key: string | undefined; body: string | null }> = [];
  const recordLostFirstReply = async (path: "tags" | "tasks") => {
    await page.route(`**/api/v1/${path}`, async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      const first = !calls.some((call) => call.path === path);
      calls.push({ path, body: request.postData(), key: request.headers()["idempotency-key"] });
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (first) return route.abort("failed");
      await route.fulfill({ response });
    });
  };
  await recordLostFirstReply("tags");
  await recordLostFirstReply("tasks");
  await open(page, "/inbox");
  const input = page.getByRole("main").getByRole("textbox", { name: "Task", exact: true });
  const raw = "Pick up keys tomorrow #errands";
  await input.fill(raw);
  await expect(page.getByRole("button", { name: /#errands.*new/i })).toBeVisible();
  expect(calls).toEqual([]);
  await input.press("Enter");
  await expect(page.getByText(/Couldn’t confirm the save/)).toBeVisible();
  await expect(input).toHaveValue(raw);
  const retry = page.getByRole("button", { name: "Retry same change", exact: true });
  await retry.click();
  await expect.poll(() => calls.length).toBe(3);
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(page.getByText("Task added", { exact: true })).toHaveCount(1);
  await expect(input).toBeEmpty();
  expect(calls.map((call) => call.path)).toEqual(["tags", "tags", "tasks", "tasks"]);
  expect(calls[0]?.key).toBeTruthy();
  expect(calls[2]?.key).toBeTruthy();
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[2]).toEqual(calls[3]);
  const persisted = await tasks();
  expect(persisted).toHaveLength(1);
  expect(persisted[0]?.title).toBe("Pick up keys");
  expect(persisted[0]?.project_id ?? null).toBeNull();
  expect(persisted[0]?.tag_ids).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("main").getByText("Pick up keys", { exact: true })).toBeVisible();
});

test.describe("phone capture", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("inline and modal correction return focus to the source without submitting", async ({
    page,
  }) => {
    await open(page, "/inbox");
    const main = page.getByRole("main");
    const field = main.getByRole("textbox", { name: "Task", exact: true });
    await field.fill("📚 Read p1 p2");
    await main.getByRole("button", { name: /P2.*select p2/i }).tap();
    expect(
      await field.evaluate((input: HTMLInputElement) =>
        input.value.slice(input.selectionStart!, input.selectionEnd!),
      ),
    ).toBe("p2");
    await main.getByRole("button", { name: 'Keep "p1", "p2" as text' }).press("Space");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("📚 Read \\p1 \\p2");
    expect(await tasks()).toEqual([]);
    await field.press("Enter");
    await expect(main.getByText("📚 Read p1 p2", { exact: true })).toBeVisible();

    await open(page, "/calendar");
    const opener = page
      .getByRole("navigation", { name: "Mobile navigation" })
      .getByRole("button", { name: "Add task" });
    await opener.focus();
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Quick Add" });
    const modalField = dialog.getByRole("textbox", { name: "Task", exact: true });
    await expect(modalField).toBeFocused();
    await modalField.fill("Email agenda @missing");
    await expect(dialog.getByText(/Couldn’t find that project/)).toBeVisible();
    await dialog.getByRole("button", { name: 'Keep "@missing" as text' }).tap();
    await expect(modalField).toHaveValue("Email agenda \\@missing");
    await expect(modalField).toBeFocused();
    await modalField.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await opener.tap();
    await expect(modalField).toHaveValue("Email agenda \\@missing");
    await dialog.getByRole("button", { name: "Add task", exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Added to Inbox", { exact: true })).toBeVisible();
  });
});
