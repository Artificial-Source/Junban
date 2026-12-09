import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type {
  AppSettingsResponse,
  MutationResponse,
  ReminderListResponse,
  TaskDto,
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

async function owner<T>(resource: string, method = "GET", data?: object): Promise<T> {
  const response = await fetch(`${server.baseUrl}/api/v1/${resource}`, {
    method,
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      "Content-Type": "application/json",
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: JSON.stringify(data),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json();
}

async function create(resource: string, data: Record<string, unknown>) {
  const { event } = await owner<MutationResponse>(resource, "POST", data);
  return event.primary!.id;
}

async function chooseTaskAction(page: Page, id: string, action: string) {
  await page.locator(`[data-task-focus-control][data-task-id="${id}"]`).press("Shift+F10");
  await page.getByRole("menuitem", { name: action, exact: true }).press("Enter");
}

test("dragging the Move grip transfers the intended card and keeps keyboard Move available", async ({
  page,
}) => {
  const project = await create("projects", { name: "Repairs", view: "board", color: "#2563eb" });
  await create("sections", { project_id: project, name: "Ready" });
  const id = await create("tasks", { project_id: project, title: "Mend the gate" });
  await create("tasks", { project_id: project, title: "Oil the latch" });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, `/projects/${project}`));
  const grip = page.getByRole("button", { name: "Move task Mend the gate" });
  const target = page.getByLabel("Ready board column");
  await grip.focus();
  const payload = await page.evaluateHandle(() => {
    const observed: { id?: string; effect?: string } = {};
    document.addEventListener(
      "dragstart",
      (event) => {
        observed.id = event.dataTransfer?.getData("text/junban-task-id");
        observed.effect = event.dataTransfer?.effectAllowed;
      },
      { once: true },
    );
    return observed;
  });
  await grip.dragTo(target);
  expect(await payload.jsonValue()).toEqual({ id, effect: "move" });
  await expect(target.getByText("Mend the gate")).toBeVisible();
  await page.reload();
  await expect(target.getByText("Mend the gate")).toBeVisible();
  const source = page.getByLabel("No Section board column");
  await expect(source.getByText("Oil the latch")).toBeVisible();
  await grip.press("Enter");
  await page.getByRole("menuitem", { name: "No Section" }).press("Enter");
  await expect(source.getByText("Mend the gate")).toBeVisible();
});

test("j and k focus visible rows; detail arrows guard drafts and return focus to the last row", async ({
  page,
}) => {
  for (const title of ["Match the stain", "Cut the rail", "Fit the hinge"])
    await create("tasks", { title });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  const rows = page.locator("[data-task-focus-control]");
  await expect(rows).toHaveCount(3);
  const titles = await rows.allTextContents();
  await page.getByRole("main").focus();
  await page.keyboard.press("j");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("k");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("Enter");
  const title = page.getByRole("textbox", { name: "Task title", exact: true });
  const next = page.getByRole("button", { name: "Next task" });
  const previous = page.getByRole("button", { name: "Previous task" });
  await expect(title).toHaveValue(titles[0]);
  await expect(previous).toBeDisabled();
  await title.fill("Unsaved change");
  await expect(next).toBeDisabled();
  await title.fill(titles[0]);
  await next.click();
  await expect(title).toHaveValue(titles[1]);
  await next.click();
  await expect(title).toHaveValue(titles[2]);
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(title).toHaveValue(titles[1]);
  await page.keyboard.press("Escape");
  await expect(rows.nth(1)).toBeFocused();
});

test("keyboard and pointer menus duplicate independently and copy only the original task URL", async ({
  page,
  context,
}) => {
  const id = await create("tasks", {
    title: "Press the seams",
    priority: 2,
    estimated_minutes: 25,
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.baseUrl });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox?from=private"));
  const original = page.locator(`[data-task-focus-control][data-task-id="${id}"]`);
  await original.press("Shift+F10");
  const actions = page.getByRole("menu", { name: "Task actions: Press the seams" });
  await actions.getByRole("menuitem", { name: "Duplicate", exact: true }).press("Enter");
  const copy = page.getByRole("button", { name: /^Press the seams \(copy\)\s*, priority 2$/ });
  await expect(copy).toBeVisible();
  expect(await copy.getAttribute("data-task-id")).not.toBe(id);
  await original.click({ button: "right" });
  await actions.getByRole("menuitem", { name: "Copy link", exact: true }).click();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toBe(`${server.baseUrl}/tasks/${id}`);
  await page.goto(url);
  await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue("Press the seams");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Undo on Task duplicated removes the copy and its reminder together", async ({ page }) => {
  const tag = await create("tags", { name: "Workshop", color: "#2563eb" });
  const id = await create("tasks", { title: "Return the clamps", tag_ids: [tag] });
  const remind_at = "2099-01-15T09:00:00Z";
  await owner(`tasks/${id}/reminders/reschedule`, "POST", { remind_at });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  await chooseTaskAction(page, id, "Duplicate");
  const copy = page
    .locator("[data-task-focus-control]")
    .filter({ hasText: "Return the clamps (copy)" });
  await expect(copy).toBeVisible();
  const copyId = await copy.getAttribute("data-task-id");
  expect((await owner<TaskDto>(`tasks/${copyId}`)).tag_ids).toEqual([tag]);
  await expect
    .poll(() => owner<ReminderListResponse>(`tasks/${copyId}/reminders`))
    .toMatchObject({ reminders: [{ task_id: copyId, remind_at, state: "pending" }] });
  await page
    .getByText("Task duplicated", { exact: true })
    .locator("..")
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(copy).toHaveCount(0);
  expect(await owner<ReminderListResponse>(`tasks/${id}/reminders`)).toMatchObject({
    reminders: [{ task_id: id, remind_at, state: "pending" }],
  });
});

test("duplicating February preserves the monthly anchor and empty planning fields", async ({
  page,
}) => {
  const id = await create("tasks", {
    title: "Close the month",
    due_date: "2099-01-31",
    recurrence_rule: "monthly",
  });
  await owner(`tasks/${id}/complete`, "POST");
  const pending = async () => (await owner<TaskListResponse>("tasks?status=pending")).tasks;
  const [february] = await pending();
  expect(february.due_date).toBe("2099-02-28");
  const { task_defaults } = await owner<AppSettingsResponse>("settings");
  await owner("settings", "PATCH", {
    task_defaults: { ...task_defaults, default_priority: 1, default_estimated_minutes: 30 },
  });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  await chooseTaskAction(page, february.id, "Duplicate");
  await expect(
    page.getByRole("button", { name: "Edit task: Close the month (copy)", exact: true }),
  ).toBeVisible();
  const copy = (await pending()).find((task) => task.id !== february.id)!;
  expect(copy.priority ?? null).toBeNull();
  expect(copy.estimated_minutes ?? null).toBeNull();
  await owner(`tasks/${february.id}/complete`, "POST");
  await owner(`tasks/${copy.id}/complete`, "POST");
  expect((await pending()).map((task) => task.due_date)).toEqual(["2099-03-31", "2099-03-31"]);
});

test("a task with a maximum-length title can be duplicated", async ({ page }) => {
  const title = "x".repeat(500);
  const id = await create("tasks", { title });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  await chooseTaskAction(page, id, "Duplicate");
  await expect(page.locator("[data-task-focus-control]")).toHaveCount(2);
  expect((await owner<TaskListResponse>("tasks")).tasks.map((task) => task.title)).toEqual([
    title,
    title,
  ]);
});

for (const [browserZone, instant] of [
  ["America/Los_Angeles", "2027-01-02T01:00:00Z"], // UTC owner has already started Saturday.
  ["Europe/London", "2027-01-03T04:30:00Z"], // New York owner is still on Saturday at 23:30.
]) {
  test.describe(`owner civil day shortcuts in ${browserZone}`, () => {
    test.use({ timezoneId: browserZone });
    test("relative menu dates use the owner day, including weekday shortcuts", async ({ page }) => {
      const id = await create("tasks", { title: "Sweep the floor" });
      await page.clock.setFixedTime(new Date(instant));
      await page.route(/\/api\/v1\/tasks\?/, async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: { ...(await response.json()), as_of_date: "2027-01-02" },
        });
      });
      await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
      for (const [choice, date] of [
        ["Today", "2027-01-02"],
        ["Tomorrow", "2027-01-03"],
        ["Next week", "2027-01-04"],
        ["Next weekend", "2027-01-09"],
      ]) {
        await chooseTaskAction(page, id, "Due date");
        await page.getByRole("menuitem", { name: choice, exact: true }).press("Enter");
        await expect.poll(async () => (await owner<TaskDto>(`tasks/${id}`)).due_date).toBe(date);
      }
    });
  });
}

for (const width of [390, 1280]) {
  test(`row menu is readable and keyboard-operable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await create("tasks", { title: "Bind the field notes" });
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
    const row = page.locator("[data-task-focus-control]");
    await row.press("Shift+F10");
    const panel = page.getByRole("dialog", { name: "Actions for Bind the field notes" });
    await expect(panel.getByRole("menuitem", { name: "Edit", exact: true })).toBeFocused();
    await expect(panel).toHaveScreenshot(`task-menu-${width}.png`, { animations: "disabled" });
    await panel.getByRole("menuitem", { name: "Priority", exact: true }).press("ArrowRight");
    await panel.getByRole("menuitemcheckbox", { name: "Priority 1" }).press("Enter");
    await expect(panel).toHaveCount(0);
    await expect(row).toBeFocused();
    await row.press("Shift+F10");
    await panel.getByRole("menuitem", { name: "Priority", exact: true }).press("Enter");
    await expect(panel.getByRole("menuitemcheckbox", { name: "Priority 1" })).toBeChecked();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(row).toBeFocused();
    await row.press("Shift+F10");
    await panel.getByRole("menuitem", { name: "Add subtask" }).press("Enter");
    const child = page.getByRole("textbox", { name: "New subtask name" });
    await expect(child).toBeFocused();
    await page.keyboard.type("Fold the map");
    await expect(child).toHaveValue("Fold the map");
    await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue(
      "Bind the field notes",
    );
  });
}

test("only a confirmed completion animates, including after the row leaves the list", async ({
  page,
}) => {
  const id = await create("tasks", { title: "Send the repair invoice", due_date: "2020-01-01" });
  await create("tasks", { title: "Seal the envelope", due_date: "2020-01-01" });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/today"));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const bursts = await page.evaluateHandle(() => {
    const seen: Element[] = [];
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (node instanceof Element && node.hasAttribute("data-completion-burst"))
            seen.push(node);
        }
    }).observe(document.body, { childList: true });
    return seen;
  });
  const complete = page.getByRole("button", { name: "Complete task: Send the repair invoice" });
  const endpoint = `**/api/v1/tasks/${id}/complete`;
  await page.route(endpoint, (route) =>
    route.fulfill({ status: 403, json: { error: { code: "forbidden", message: "Read only" } } }),
  );
  await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith("/complete") && response.status() === 403,
    ),
    complete.click(),
  ]);
  await expect(complete).toBeEnabled();
  expect(await bursts.evaluate((events) => events.length)).toBe(0);
  await page.unroute(endpoint);
  await complete.click();
  await expect(complete).toHaveCount(0);
  await expect.poll(() => bursts.evaluate((events) => events.length)).toBe(1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const remaining = page.getByRole("button", { name: "Complete task: Seal the envelope" });
  await remaining.click();
  await expect(remaining).toHaveCount(0);
  expect(await bursts.evaluate((events) => events.length)).toBe(1);
});

test("initial main focus waits until the workspace's project shortcut is usable", async ({
  page,
}) => {
  const settings = Promise.withResolvers<void>();
  await page.route("**/api/v1/settings", async (route) => {
    await settings.promise;
    await route.continue();
  });
  const main = page.getByRole("main");
  try {
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
    await expect(main.getByText("Loading workspace…")).toBeVisible();
    await expect(main).not.toBeFocused();
  } finally {
    settings.resolve();
  }
  await expect(main).toBeFocused();
  await page.keyboard.press("g");
  await page.keyboard.press("n");
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("hidden views and chords stay out of commands without disabling task keys or theme", async ({
  page,
}) => {
  const headers = {
    Authorization: "Bearer " + server.token,
    Origin: server.baseUrl,
    "Idempotency-Key": randomUUID(),
  };
  const saved = await page.request.patch(server.baseUrl + "/api/v1/settings", {
    headers,
    data: {
      visible_views: [],
      workflow: {
        filters_enabled: false,
        chords_enabled: false,
        duration_enabled: false,
        comments_enabled: false,
      },
    },
  });
  expect(saved.ok()).toBe(true);
  await create("tasks", { title: "Choose the cover stock", estimated_minutes: 42 });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  const main = page.getByRole("main");
  const row = main.locator("[data-task-focus-control]");
  await expect(row).toBeVisible();
  await main.focus();
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect(page).toHaveURL(/\/inbox$/);
  await page.keyboard.press("Control+Shift+p");
  const filter = page.getByRole("combobox", { name: "Filter commands" });
  await filter.fill("Go to Calendar");
  await expect(page.getByRole("option")).toHaveCount(0);
  await filter.fill("Go to Filters");
  await expect(page.getByRole("option")).toHaveCount(0);
  await filter.press("Escape");
  await main.focus();
  const before = await page.locator("html").evaluate((el) => el.matches(".dark, .nord"));
  await page.keyboard.press("Control+Shift+d");
  await expect
    .poll(() => page.locator("html").evaluate((el) => el.matches(".dark, .nord")))
    .toBe(!before);
  await page.keyboard.press("j");
  await expect(row).toBeFocused();
  await row.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Activity", exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("Estimated minutes")).toHaveCount(0);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("More actions reschedules an overdue task, then a regular row, by touch alone", async ({
    page,
  }) => {
    const id = await create("tasks", { title: "Return the drill", due_date: "2020-01-01" });
    const dueDate = async () =>
      (await owner<TaskListResponse>("tasks")).tasks.find((task) => task.id === id)?.due_date;
    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/today"));
    const overdue = page.getByRole("region", { name: "Overdue" });
    // By label, not role: the open menu is modal, so the button behind it is inert.
    const more = page.getByLabel("More actions: Return the drill");
    const actions = page.getByRole("dialog", { name: "Actions for Return the drill" });
    await expect(overdue.locator(more)).toHaveAttribute("aria-expanded", "false");

    await more.tap();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    const box = (await actions.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");
    await expect(actions).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(more).toHaveAttribute("aria-expanded", "false");

    const { as_of_date: today } = await owner<TaskListResponse>("tasks?limit=1");
    await more.tap();
    await actions.getByRole("menuitem", { name: "Due date", exact: true }).tap();
    await actions.getByRole("menuitem", { name: "Today", exact: true }).tap();
    await expect(overdue).toHaveCount(0);
    await expect.poll(dueDate).toBe(today);

    // The task is now an ordinary Today row, which carries the same button.
    await more.tap();
    await actions.getByRole("menuitem", { name: "Due date", exact: true }).tap();
    await actions.getByRole("menuitem", { name: "Tomorrow", exact: true }).tap();
    await expect(more).toHaveCount(0);
    const tomorrow = new Date(`${today}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    await expect.poll(dueDate).toBe(tomorrow.toISOString().slice(0, 10));
  });
});
