import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type {
  AppSettingsResponse,
  MutationResponse,
  TaskListResponse,
} from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => {
  await server?.cleanup();
});

const taskComposer = (page: Page) =>
  page.getByRole("main").getByRole("textbox", { name: "Task", exact: true });
const mobileNav = (page: Page) => page.getByRole("navigation", { name: "Mobile navigation" });
const drawer = (page: Page) => page.getByRole("dialog", { name: "Navigation drawer" });

function connect(page: Page, path = "/today") {
  return page.goto(appUrlWithToken(server.baseUrl, server.token, path));
}

async function owner(path: string, method = "GET", body?: object) {
  return fetch(`${server.baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("a write before live updates connect keeps its draft and a deliberate new save gets a new key", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  const title = "Return library books";
  const otherTitle = "Replace lamp battery";
  const stream = /\/api\/v1\/events\?/;
  const taskRequests: Array<{ key: string | undefined; body: string | null }> = [];
  const receipts: MutationResponse[] = [];
  await page.route(stream, (route) => route.abort());
  await page.route("**/api/v1/tasks/capture", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    taskRequests.push({ key: request.headers()["idempotency-key"], body: request.postData() });
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    receipts.push(await response.json());
    if (receipts.length === 1) return route.abort("failed");
    await route.fulfill({ response });
  });
  await connect(other, "/inbox");
  await connect(page, "/inbox");
  await expect(page.getByText("Live updates paused. This view may be out of date.")).toBeVisible();

  const draft = taskComposer(page);
  await draft.fill(title);
  await draft.press("Enter");
  await expect(page.getByText(/Couldn’t confirm the save/)).toBeVisible();
  await expect(draft).toHaveValue(title);
  await expect(other.getByRole("main").getByText(title, { exact: true })).toBeVisible();
  expect(receipts[0]?.event.event_type).toBe("task.created");
  expect(taskRequests[0]?.key).toBe(receipts[0]?.event.operation_id);

  await taskComposer(other).fill(otherTitle);
  await taskComposer(other).press("Enter");
  await expect(other.getByText("Task added", { exact: true })).toHaveCount(1);
  await page.unroute(stream);
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect(page.getByText("Live updates paused. This view may be out of date.")).toBeHidden();
  await expect(page.getByRole("main").getByText(otherTitle, { exact: true })).toBeVisible();
  await expect(page.getByText(/Couldn’t confirm the save/)).toBeVisible();
  await expect(page.getByText("Task added", { exact: true })).toHaveCount(0);
  await expect(draft).toHaveValue(title);

  await expect(page.getByRole("button", { name: "Retry same change", exact: true })).toHaveCount(0);
  await expect(draft).toBeEditable();
  await expect(page.getByText(/Check your list before adding again/)).toBeVisible();
  const newTitle = "Water the basil";
  await draft.fill(newTitle);
  await draft.press("Enter");
  await expect(draft).toHaveValue("");
  await expect(page.getByText("Task added", { exact: true })).toHaveCount(1);
  expect(taskRequests).toHaveLength(2);
  expect(taskRequests[1]?.key).toBe(receipts[1]?.event.operation_id);
  expect(taskRequests[1]?.key).not.toBe(taskRequests[0]?.key);
  const list = await owner("/tasks");
  expect(list.ok).toBe(true);
  const { tasks }: TaskListResponse = await list.json();
  expect(tasks.filter((task) => task.title === title)).toHaveLength(1);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(other.getByRole("main").getByText(newTitle, { exact: true })).toBeHidden();
  await expect(other.getByRole("main").getByText(title, { exact: true })).toBeVisible();
  await expect(other.getByRole("main").getByText(otherTitle, { exact: true })).toBeVisible();
});

test("a denied write is not a sign-out, and an interruption before commit preserves the draft", async ({
  page,
}) => {
  await connect(page, "/inbox");
  const draft = taskComposer(page);
  const title = "Water the fern";
  await draft.fill(title);
  let attempts = 0;
  await page.route("**/api/v1/tasks/capture", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (++attempts > 1) return route.abort("connectionrefused");
    await route.fulfill({
      status: 403,
      json: {
        request_id: "denied",
        error: { code: "forbidden", message: "Scope denied", retryable: false },
      },
    });
  });
  await draft.press("Enter");
  await expect(page.getByRole("form", { name: "Add a task" }).getByRole("alert")).toHaveText(
    "This connection link doesn’t allow that change.",
  );
  await expect(draft).toHaveValue(title);
  await expect(page.getByRole("button", { name: "Retry same change" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();

  await draft.press("Enter");
  await expect(page.getByText(/Couldn’t confirm the save/)).toBeVisible();
  await page.getByRole("button", { name: "Check the list", exact: true }).click();
  await expect(draft).toHaveValue(title);
  const list = await owner("/tasks");
  expect(list.ok).toBe(true);
  const { tasks }: TaskListResponse = await list.json();
  expect(tasks).toEqual([]);
  expect(attempts).toBe(2);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
});

test("connection details are the first Tab stop on a cold visit", async ({ page }) => {
  await page.goto(`${server.baseUrl}/today`, { waitUntil: "commit" });
  const summary = page.getByText("Running Junban yourself?", { exact: true });
  await expect(summary).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("http://127.0.0.1:4219/#access_token=TOKEN", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Find your data folder" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(summary).toBeFocused();
  await page.keyboard.press("Space");
  await expect(
    page.getByText("http://127.0.0.1:4219/#access_token=TOKEN", { exact: true }),
  ).toBeHidden();
});

test("first capture and palette manage focus without taking Select All", async ({ page }) => {
  await page.goto(`${server.baseUrl}/today`);
  await expect(page.getByText("Running Junban yourself?", { exact: true })).toBeVisible();
  await connect(page);
  const card = page
    .getByRole("main")
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Start with one task" }) })
    .filter({ has: page.getByRole("button", { name: "Not now" }) })
    .last();
  const draft = taskComposer(page);
  const example = "Return library books tomorrow p2";
  await expect(card).toBeVisible();
  await draft.fill("A different draft");
  await expect(card.getByRole("button", { name: example })).toBeDisabled();
  await draft.press("ControlOrMeta+a");
  const selection = await draft.evaluate((field) =>
    field instanceof HTMLInputElement ? [field.selectionStart, field.selectionEnd] : null,
  );
  expect(selection).toEqual([0, "A different draft".length]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Backspace");
  const suggestion = card.getByRole("button", { name: example });
  await suggestion.focus();
  await page.keyboard.press("Enter");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(example);
  const beforeAdd = await owner("/tasks");
  expect(((await beforeAdd.json()) as TaskListResponse).tasks).toEqual([]);
  await card.getByRole("button", { name: "Not now", exact: true }).press("Enter");
  await expect(card).toBeHidden();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(example);

  const search = page.getByRole("button", { name: "Search", exact: true });
  await search.focus();
  await page.keyboard.press("ControlOrMeta+Shift+p");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(search).toBeFocused();

  const sidebar = page.getByRole("complementary", { name: "Main navigation" });
  await sidebar.getByRole("button", { name: "Add task", exact: true }).press("Enter");
  await expect(draft).toBeFocused();
  await sidebar.getByRole("link", { name: "Inbox", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByRole("main")).toBeFocused();
  await expect(taskComposer(page)).not.toBeFocused();
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
  });

  test("all five targets respond to touch while a toast is present; More opens the enabled reviews", async ({
    page,
  }) => {
    const settings = await owner("/settings");
    expect(settings.ok).toBe(true);
    const { features }: AppSettingsResponse = await settings.json();
    const setFeatures = await owner("/settings", "PATCH", {
      features: { ...features, daily_planning_enabled: true, weekly_review_enabled: true },
    });
    expect(setFeatures.ok, `${setFeatures.status}: ${await setFeatures.text()}`).toBe(true);
    await connect(page, "/inbox");
    // Positive safe-area fixture; the controls are still activated through actual touch events.
    await page.addStyleTag({ content: ":root { --junban-safe-area-bottom: 20px; }" });
    const nav = mobileNav(page);
    const add = nav.getByRole("button", { name: "Add task", exact: true });
    await add.tap();
    await expect(taskComposer(page)).toBeFocused();
    await taskComposer(page).fill("Organize desk drawer");
    await taskComposer(page).press("Enter");
    const toast = page.getByText("Task added", { exact: true });
    await expect(toast).toBeVisible();
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await undo.focus(); // Keep the timer paused while testing every target's hit area.
    for (const control of [
      nav.getByRole("link", { name: "Inbox" }),
      nav.getByRole("link", { name: "Today" }),
      add,
      nav.getByRole("link", { name: "Upcoming" }),
      nav.getByRole("button", { name: "Open navigation menu" }),
    ]) {
      const visible = await control.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.width >= 44 &&
          rect.height >= 44 &&
          el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        );
      });
      expect(visible).toBe(true);
    }
    await nav.getByRole("link", { name: "Today" }).tap();
    await expect(page).toHaveURL(`${server.baseUrl}/`);
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Today", exact: true }),
    ).toBeVisible();
    await add.tap();
    await expect(taskComposer(page)).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await nav.getByRole("link", { name: "Upcoming" }).tap();
    await expect(page).toHaveURL(/\/upcoming$/);
    await nav.getByRole("link", { name: "Inbox" }).tap();
    await expect(page).toHaveURL(/\/inbox$/);
    const menu = nav.getByRole("button", { name: "Open navigation menu" });
    await menu.tap();
    await expect(drawer(page)).toBeVisible();
    const more = drawer(page).getByRole("button", { name: "More views" });
    if ((await more.getAttribute("aria-expanded")) === "false") await more.tap();
    await expect(drawer(page).getByRole("link", { name: "AI Assistant" })).toBeVisible();
    for (const [label, name] of [
      ["Plan My Day", /Review Overdue|Today’s Focus|Today's Focus/i],
      ["End of Day", /Today's Wins/i],
      ["Weekly Review", /Weekly Review/i],
    ] as const) {
      await drawer(page).getByRole("button", { name: label, exact: true }).tap();
      await expect(drawer(page)).toBeHidden();
      const review = page.getByRole("dialog", { name });
      await expect(review).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(review).toBeHidden();
      await menu.tap();
    }
    await page.keyboard.press("Escape");
    await expect(drawer(page)).toBeHidden();
    await expect(menu).toBeFocused();

    await menu.tap();
    await drawer(page).getByRole("link", { name: "Completed", exact: true }).tap();
    await expect(page).toHaveURL(/\/completed$/);
    await add.tap();
    const quickAdd = page.getByRole("dialog", { name: "Quick Add", exact: true });
    await expect(quickAdd.getByRole("textbox", { name: "Task", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(quickAdd).toBeHidden();
    await expect(add).toBeFocused();
  });
});

test("the design font ships with the app and loads from its own origin", async ({ page }) => {
  await connect(page);
  await expect(taskComposer(page)).toBeVisible();
  const faces = await page.evaluate(async () =>
    (await document.fonts.load('600 16px "Outfit"', "Aa")).map((face) => ({
      family: face.family.replaceAll('"', ""),
      status: face.status,
    })),
  );
  expect(faces).toEqual([{ family: "Outfit", status: "loaded" }]);

  const preload = await page.locator('link[rel="preload"][as="font"]').getAttribute("href");
  const font = await page.request.get(new URL(preload!, server.baseUrl).href);
  expect(font.headers()["content-type"]).toBe("font/woff2");
  expect(font.headers()["cache-control"]).toContain("immutable");
});
