import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type {
  AiConfigResponse,
  AppSettingsResponse,
  CreateProjectRequest,
  CreateTaskRequest,
  HostListResponse,
  MutationResponse,
  TaskDto,
  TaskListResponse,
  TimeBlockListResponse,
} from "../../src/ui/api/types";
import { ACCENT_SWATCHES } from "../../src/ui/views/settings/settingsHelpers";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";
import { enableReferencePomodoro, ownerJson, settingsRestorer } from "./owner-api";

let server: ServerContext;
let restoreSettings: () => Promise<unknown>;
test.beforeAll(async () => {
  server = await startServer({ seed: true });
  restoreSettings = await settingsRestorer(server);
});
// Tests share one server; put settings back so each test starts from the seed.
test.afterEach(() => restoreSettings());
test.afterAll(async () => {
  await server?.cleanup();
});

function open(page: Page, path: string, token = server.token) {
  return page.goto(appUrlWithToken(server.baseUrl, token, path));
}

function api<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  return ownerJson<T>(server, path, method, data);
}

async function seedTask(body: CreateTaskRequest): Promise<TaskDto> {
  const receipt = await api<MutationResponse>("/tasks", "POST", body);
  const snapshot = receipt.event.snapshot;
  expect(snapshot?.resource_type).toBe("task");
  if (snapshot?.resource_type !== "task") throw new Error("Task snapshot not found in receipt");
  return snapshot.task;
}

async function seedProject(body: CreateProjectRequest): Promise<string> {
  const {
    event: { snapshot },
  } = await api<MutationResponse>("/projects", "POST", body);
  expect(snapshot?.resource_type).toBe("project");
  if (snapshot?.resource_type !== "project")
    throw new Error("Project snapshot not found in receipt");
  return snapshot.project.id;
}

const main = (page: Page) => page.getByRole("main");

async function palette(page: Page, title: string) {
  await page.keyboard.press("Control+Shift+P");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await dialog.getByRole("combobox").fill(title);
  await expect(dialog.getByRole("option", { name: new RegExp(title, "i") })).toBeVisible();
  await dialog.getByRole("combobox").press("ArrowDown");
  await dialog.getByRole("combobox").press("Enter");
}

test("a missing plugin view settles without requesting a render", async ({ page }) => {
  let renders = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/surfaces/missing/render")) renders += 1;
  });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/ext/unknown.plugin/missing"));
  await expect(page.getByText("This plugin view is unavailable.", { exact: true })).toBeVisible();
  expect(renders).toBe(0);
});

test("verified signed plugin command opens by keyboard, validates IDs, and reports real results", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const pluginId = "import-typescript";
  const registry = await api<{
    entries: Array<{ plugin_id: string; version: string; package_sha256: string }>;
  }>("/plugins/registry");
  const entry = registry.entries.find((candidate) => candidate.plugin_id === pluginId);
  if (!entry) throw new Error("Signed reference is absent from the verified registry");
  await api(`/plugins/registry/${pluginId}/install`, "POST", {
    version: entry.version,
    expected_package_sha256: entry.package_sha256,
    replace_existing: false,
    allow_downgrade: false,
  });
  const installed = await api<{
    provenance: string;
    package_generation: number;
    requested_permissions: unknown[];
  }>(`/plugins/${pluginId}`);
  expect(installed.provenance).toBe("bundled");
  await api(`/plugins/${pluginId}/grants`, "PUT", {
    package_generation: installed.package_generation,
    permissions: installed.requested_permissions,
  });
  await api(`/plugins/${pluginId}/enable`, "POST");
  const task = await seedTask({ title: "Task ready for the signed command" });

  const pageErrors: string[] = [];
  const commandPosts: unknown[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().endsWith(`/plugins/${pluginId}/commands/bulk-complete`)
    ) {
      commandPosts.push(request.postDataJSON());
    }
  });
  await open(page, "/today");
  await expect(main(page).getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await expect(main(page)).toBeFocused();
  await palette(page, "Bulk complete tasks");
  const dialog = page.getByRole("dialog", { name: "Bulk complete tasks" });
  await dialog.getByRole("button", { name: "Run command" }).click();
  expect(commandPosts).toHaveLength(0);
  await dialog.getByRole("textbox", { name: /Tasks/ }).fill(task.id);
  await dialog.getByRole("button", { name: "Run command" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Command completed.");
  expect(commandPosts).toHaveLength(1);
  expect(commandPosts[0]).toMatchObject({
    values: [{ name: "task-ids", value: { tag: "task-id-list", val: [task.id] } }],
  });
  expect((await api<TaskDto>(`/tasks/${task.id}`)).status).toBe("completed");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  await palette(page, "Bulk complete tasks");
  await dialog.getByRole("textbox", { name: /Tasks/ }).fill("not-a-task-id");
  await dialog.getByRole("button", { name: "Run command" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Enter a valid ID");
  await expect(dialog.getByRole("button", { name: "Retry command" })).toBeEnabled();
  expect(commandPosts).toHaveLength(1);
  await dialog.getByRole("textbox", { name: /Tasks/ }).fill(randomUUID());
  await dialog.getByRole("button", { name: "Retry command" }).click();
  await expect(dialog.getByRole("alert").filter({ hasText: "invalidoutput" })).toBeVisible();
  // The nonexistent task rejects the effect. Once the host fences that session,
  // the old command must not be dispatchable even when the plugin starts again.
  await expect(dialog.getByRole("alert").filter({ hasText: "no longer available" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Retry command" })).toHaveCount(0);
  expect(commandPosts).toHaveLength(2);
  expect(pageErrors).toEqual([]);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(main(page).getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await api(`/plugins/${pluginId}/disable`, "POST");
});

test("a signed Pomodoro cold link and its status update through four fenced actions", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const pluginId = "pomodoro";
  await enableReferencePomodoro(server);
  const incompatible: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 409 && response.url().includes("/plugins/pomodoro/surfaces/"))
      incompatible.push(response.url());
  });
  try {
    await open(page, "/ext/pomodoro/timer");
    const timer = page.getByTestId("plugin-view-host");
    const status = page.getByTestId("plugin-status-bar");
    await expect(timer.getByText("25:00", { exact: true })).toBeVisible();
    for (const label of ["Start", "Pause", "Skip", "Reset"]) {
      await expect(status.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
      const accepted = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith(
            `/surfaces/timer/actions/${label.toLowerCase()}`,
          ),
      );
      await timer.getByRole("button", { name: label, exact: true }).click();
      const response = await accepted;
      expect(response.ok(), `${label} returned ${response.status()}`).toBe(true);
      expect(await response.json()).toMatchObject({ status: "completed" });
    }
    await expect(timer.getByText("Break", { exact: true })).toBeVisible();
    await expect(status.getByText("Break", { exact: true })).toBeVisible();
    expect(incompatible).toEqual([]);
  } finally {
    await api(`/plugins/${pluginId}/disable`, "POST");
  }
  let disabledRenders = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/plugins/pomodoro/surfaces/timer/render")) disabledRenders += 1;
  });
  await open(page, "/ext/pomodoro/timer");
  await expect(page.getByText("This plugin view is unavailable.", { exact: true })).toBeVisible();
  expect(disabledRenders).toBe(0);
});

test("search to task details closes with Escape and returns focus to the search opener", async ({
  page,
}) => {
  const task = await seedTask({ title: "Focus returns after nested search" });
  await open(page, "/today");
  const search = page.getByRole("button", { name: "Search", exact: true });
  await search.click();
  const query = page.getByRole("combobox", { name: "Search tasks" });
  await query.fill(task.title);
  await page.getByRole("option", { name: new RegExp(task.title) }).click();
  const editor = page.getByTestId("task-detail-surface");
  const title = editor.getByRole("textbox", { name: "Task title" });
  await expect(title).toBeFocused();
  await title.press("Escape");
  await expect(editor).toBeHidden();
  await expect(search).toBeFocused();
  await expect(main(page).getByRole("heading", { name: "Today", exact: true })).toBeVisible();
});

test("two tabs merge untouched task fields and the direct task page remains nonmodal", async ({
  page,
  context,
}) => {
  const task = await seedTask({ title: "Original draft title", priority: 4 });
  const second = await context.newPage();
  await Promise.all([open(page, `/tasks/${task.id}`), open(second, `/tasks/${task.id}`)]);
  const originalTitle = page.getByRole("textbox", { name: "Task title" });
  await expect(originalTitle).toHaveValue(task.title);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await originalTitle.fill("Title from tab A");
  await second.getByRole("button", { name: "Priority P1" }).click();
  await second.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => (await api<TaskDto>(`/tasks/${task.id}`)).priority).toBe(1);
  await expect(originalTitle).toHaveValue("Title from tab A");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect
    .poll(() => api<TaskDto>(`/tasks/${task.id}`))
    .toMatchObject({ title: "Title from tab A", priority: 1 });
  await expect(second.getByRole("textbox", { name: "Task title" })).toHaveValue("Title from tab A");
  await second.close();
  await page.getByRole("button", { name: "Close task details" }).click();
  await expect(page).toHaveURL(/\/today$/);
});

test("New York keeps deadline instant, clears both due fields, and uses server Today", async ({
  browser,
}) => {
  const task = await seedTask({
    title: "Calendar precision case",
    due_date: "2026-12-15",
    due_time: { time: "13:28:00", time_zone: "America/New_York" },
    deadline: "2026-12-15T18:28:47.123Z",
  });
  const context = await browser.newContext({ timezoneId: "America/New_York" });
  try {
    const page = await context.newPage();
    await open(page, `/tasks/${task.id}`);
    await expect(page.getByLabel("Deadline", { exact: true })).toHaveValue("2026-12-15T13:28");
    await page.getByRole("button", { name: "Clear due date" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect
      .poll(async () => {
        const current = await api<TaskDto>(`/tasks/${task.id}`);
        return {
          dueDate: current.due_date ?? null,
          dueTime: current.due_time ?? null,
          deadline: current.deadline,
        };
      })
      .toEqual({ dueDate: null, dueTime: null, deadline: "2026-12-15T18:28:47.123Z" });
    const today = await api<TaskListResponse>("/tasks?view=today&limit=1");
    await open(page, "/today");
    await expect(main(page).locator("time").first()).toHaveAttribute("datetime", today.as_of_date);
  } finally {
    await context.close();
  }
});

test("search and explicit project board survive direct links, reload, and history", async ({
  page,
}) => {
  const projectId = await seedProject({ name: "Explicit Board", color: "#3366ff", view: "list" });
  const task = await seedTask({ title: "Searchable workspace fixture", project_id: projectId });
  await open(page, "/search");
  await expect(main(page).getByRole("heading", { name: "Search tasks" })).toBeVisible();
  const query = main(page).getByRole("combobox", { name: "Search tasks" });
  await query.fill(task.title);
  await expect(page.getByRole("option", { name: new RegExp(task.title) })).toBeVisible();
  await query.press("Enter");
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Task title" })).toHaveValue(
    task.title,
  );
  await page.keyboard.press("Escape");
  await expect(query).toBeFocused();
  await page.goto(`${server.baseUrl}/projects/${projectId}/board`);
  await expect(main(page).getByRole("region", { name: "Explicit Board board" })).toBeVisible();
  await page.reload();
  await expect(main(page).getByRole("region", { name: "Explicit Board board" })).toBeVisible();
  await page.goBack();
  await expect(query).toBeVisible();
});

test("a delayed prior search cannot open the wrong task on Enter", async ({ page }) => {
  const old = await seedTask({ title: "Previous search result" });
  const latest = await seedTask({ title: "Current search result" });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/tasks\?.*\bsearch=/, async (route) => {
    if (new URL(route.request().url()).searchParams.get("search") === old.title) {
      await held;
      await route.continue().catch(() => undefined);
    } else {
      await route.continue();
    }
  });
  await open(page, "/search");
  const query = main(page).getByRole("combobox", { name: "Search tasks" });
  const sent = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get("search") === old.title,
  );
  await query.fill(old.title);
  await sent;
  await query.fill(latest.title);
  await query.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("option", { name: new RegExp(latest.title) })).toBeVisible();
  release();
  await query.press("Enter");
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Task title" })).toHaveValue(
    latest.title,
  );
});

test("project paging preserves concurrently moved hidden siblings and reaches later pages", async ({
  browser,
  page,
}) => {
  test.setTimeout(45_000);
  const projectId = await seedProject({
    name: "Paginated Project",
    color: "#3366ff",
    view: "list",
  });
  const terminal = await seedTask({
    title: "Completed sibling stays in its slot",
    project_id: projectId,
  });
  await api(`/tasks/${terminal.id}/complete`, "POST");
  for (let index = 0; index < 101; index += 1) {
    await seedTask({
      title: `Page member ${String(index).padStart(3, "0")}`,
      project_id: projectId,
    });
  }
  const scope = `/tasks?project_id=${projectId}&limit=100&sort=sort_order_asc`;
  const first = await api<TaskListResponse>(scope);
  const second = await api<TaskListResponse>(
    `${scope}&cursor=${encodeURIComponent(first.next_cursor!)}`,
  );
  const before = [...first.tasks, ...second.tasks].map(({ id }) => id);
  const [visibleFirst, visibleSecond] = before.filter((id) => id !== terminal.id);
  const competingOrder = [...before];
  const terminalSlot = before.indexOf(terminal.id);
  const unloadedSlot = before.length - 1;
  [competingOrder[terminalSlot], competingOrder[unloadedSlot]] = [
    competingOrder[unloadedSlot],
    competingOrder[terminalSlot],
  ];
  await page.route(
    "**/api/v1/tasks/reorder",
    async (route) => {
      await api("/tasks/reorder", "POST", { project_id: projectId, ordered_ids: competingOrder });
      await route.continue();
    },
    { times: 1 },
  );
  await open(page, `/projects/${projectId}`);
  const load = main(page).getByRole("button", { name: "Load more tasks" });
  await expect(load).toBeVisible();
  const reorders = main(page).getByRole("button", { name: /^Reorder task:/ });
  const submit = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/tasks/reorder"),
  );
  await reorders.first().press("Alt+ArrowDown");
  const response = await submit;
  expect(response.ok()).toBe(true);
  const afterFirst = await api<TaskListResponse>(scope);
  const afterSecond = await api<TaskListResponse>(
    `${scope}&cursor=${encodeURIComponent(afterFirst.next_cursor!)}`,
  );
  const expected = [...competingOrder];
  expected[competingOrder.indexOf(visibleFirst)] = visibleSecond;
  expected[competingOrder.indexOf(visibleSecond)] = visibleFirst;
  expect([...afterFirst.tasks, ...afterSecond.tasks].map(({ id }) => id)).toEqual(expected);
  await expect(load).toBeEnabled();
  await load.click();
  await expect(main(page).getByText(/^Page member \d{3}$/)).toHaveCount(101);

  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const mobile = await phone.newPage();
    await open(mobile, "/timeblocking");
    await mobile.getByTestId("add-block-btn").tap();
    const editor = mobile.getByTestId("timeblocking-editor-dialog");
    const selector = editor.getByTestId("editor-task");
    await expect(selector).toBeVisible();
    const initial = await selector.locator("option").count();
    await editor.getByRole("button", { name: "Load more tasks" }).tap();
    await expect.poll(() => selector.locator("option").count()).toBeGreaterThan(initial);
  } finally {
    await phone.close();
  }
});

test("project reorder keeps a hidden completion undoable", async ({ page }) => {
  const projectId = await seedProject({
    name: "Reorder with a completed sibling",
    color: "#3366ff",
    view: "list",
  });
  for (const title of ["First pending", "Second pending", "Completed sibling"]) {
    await seedTask({ title, project_id: projectId });
  }
  const scope = `/tasks?project_id=${projectId}&sort=sort_order_asc`;
  const {
    tasks: [first, second, hidden],
  } = await api<TaskListResponse>(scope);
  expect(new Set([first.sort_order, second.sort_order, hidden.sort_order]).size).toBe(3);
  const completion = await api<MutationResponse>(`/tasks/${hidden.id}/complete`, "POST");
  const { tasks: before } = await api<TaskListResponse>(scope);

  await open(page, `/projects/${projectId}`);
  const reorder = main(page).getByRole("button", { name: `Reorder task: ${first.title}` });
  const submit = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/tasks/reorder"),
  );
  await reorder.press("Alt+ArrowDown");
  expect((await submit).ok()).toBe(true);

  const { tasks } = await api<TaskListResponse>(scope);
  expect(tasks.map(({ id }) => id)).toEqual([second.id, first.id, hidden.id]);
  expect(tasks[2]).toEqual(before[2]);
  await api(`/operations/${completion.event.operation_id}/undo`, "POST");
  const { tasks: restored } = await api<TaskListResponse>(scope);
  expect(restored[2].status).toBe("pending");
});

test("a project with 100 terminal rows still shows its pending task on the first page", async ({
  page,
}) => {
  const projectId = await seedProject({
    name: "Terminal-heavy Project",
    color: "#3366ff",
    view: "list",
  });
  const terminalIds: string[] = [];
  for (let index = 0; index < 100; index += 1) {
    const task = await seedTask({ title: `Terminal sibling ${index}`, project_id: projectId });
    terminalIds.push(task.id);
  }
  await api("/tasks/actions", "POST", { action: { type: "complete" }, task_ids: terminalIds });
  const pending = await seedTask({ title: "First visible pending task", project_id: projectId });
  await open(page, `/projects/${projectId}`);
  await expect(main(page).getByText(pending.title, { exact: true })).toBeVisible();
  await expect(main(page).getByText(/^Terminal sibling /)).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Load more tasks" })).toHaveCount(0);
});

test("Matrix offers Retry after a failed read, and cancelled tasks are not completed", async ({
  page,
}) => {
  const today = await api<TaskListResponse>("/tasks?view=today&limit=1");
  const cancelled = await seedTask({
    title: "Cancelled calendar case",
    due_date: today.as_of_date,
  });
  await api(`/tasks/${cancelled.id}/cancel`, "POST");
  await page.route(/\/api\/v1\/tasks\?/, async (route) => {
    if (new URL(route.request().url()).searchParams.get("status") === "pending") {
      await route.fulfill({
        status: 503,
        json: {
          request_id: "browser-failure",
          error: { code: "unavailable", message: "Read failed", retryable: true },
        },
      });
    } else await route.continue();
  });
  await open(page, "/matrix");
  await expect(main(page).getByRole("alert")).toContainText("Read failed");
  await page.unroute(/\/api\/v1\/tasks\?/);
  await main(page).getByRole("button", { name: "Retry" }).click();
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await open(page, "/completed");
  await expect(main(page).getByText(cancelled.title)).toHaveCount(0);
  await open(page, "/cancelled");
  await expect(main(page).getByText(cancelled.title)).toBeVisible();
  await open(page, "/calendar");
  const calendarTask = main(page).getByRole("button", { name: `Open task: ${cancelled.title}` });
  await expect(calendarTask).toHaveAccessibleDescription("Cancelled");
  await expect(
    main(page).getByRole("button", { name: `Complete task: ${cancelled.title}` }),
  ).toHaveCount(0);
});

test("the displayed filter example matches an overdue P1 with the work label", async ({ page }) => {
  const {
    event: { snapshot },
  } = await api<MutationResponse>("/tags", "POST", { name: "work", color: "#3366ff" });
  if (snapshot?.resource_type !== "tag") throw new Error("Expected a tag snapshot");
  const task = await seedTask({
    title: "Matches help query",
    priority: 1,
    due_date: "2000-01-01",
    tag_ids: [snapshot.tag.id],
  });
  await open(page, "/filters");
  const query = main(page).getByRole("textbox", { name: "Filter query" });
  const placeholder = await query.getAttribute("placeholder");
  const example = placeholder?.match(/"([^"]+)"/)?.[1];
  expect(example).toBe("p:1 overdue #work");
  await query.fill(example!);
  await query.press("Enter");
  await expect(main(page).getByText(task.title, { exact: true })).toBeVisible();
});

test("hosted settings keep CLI pins read-only and retain a rejected custom draft", async ({
  page,
}) => {
  const pin = "cli.example.test:443";
  const custom = "custom.example.test";
  const writes: unknown[] = [];
  await page.route("**/api/v1/hosts", async (route) => {
    if (route.request().method() === "PUT") {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) {
        return route.fulfill({
          status: 403,
          json: {
            request_id: "host-denial",
            error: { code: "forbidden", message: "Host update denied", retryable: false },
          },
        });
      }
    }
    const response = await route.fetch();
    const hosts = (await response.json()) as HostListResponse;
    await route.fulfill({
      response,
      json: { ...hosts, cli_hosts: [pin], hosts: [...hosts.hosts, pin] },
    });
  });
  await open(page, "/settings/hosted");
  const cli = page.getByRole("list", { name: "CLI hosts" });
  const editable = page.getByRole("list", { name: "Custom hosts" });
  const hostname = page.getByRole("textbox", { name: "Add hostname" });
  const add = page.getByRole("button", { name: "Add host", exact: true });
  await expect(cli).toContainText(pin);
  await expect(cli.getByRole("button")).toHaveCount(0);
  await hostname.fill(custom);
  await add.click();
  await expect(page.getByText("Host update denied")).toBeVisible();
  await expect(hostname).toHaveValue(custom);
  await add.click();
  await expect(editable).toContainText(custom);
  await editable.getByRole("button", { name: `Remove ${custom}` }).click();
  await expect(editable).not.toContainText(custom);
  expect(writes).toEqual([{ hosts: [custom] }, { hosts: [custom] }, { hosts: [] }]);
});

test("Escape cancels a timeline preview without moving the saved block", async ({ page }) => {
  const today = await api<TaskListResponse>("/tasks?view=today&limit=1");
  const {
    event: { snapshot },
  } = await api<MutationResponse>("/time-blocks", "POST", {
    title: "Keep the original timeblock",
    date: today.as_of_date,
    start: "09:00",
    end: "10:00",
    locked: false,
  });
  if (snapshot?.resource_type !== "time_block") throw new Error("Expected a timeblock snapshot");
  const id = snapshot.time_block.id;
  await open(page, "/timeblocking");
  await page
    .getByTestId("view-mode-selector")
    .getByRole("button", { name: "Day", exact: true })
    .click();
  const block = main(page).locator(`[data-block-id="${id}"]`);
  const original = /^Keep the original timeblock, .+, 09:00 to 10:00/;
  await expect(block).toHaveAccessibleName(original);
  await block.scrollIntoViewIfNeeded();
  const box = await block.boundingBox();
  if (!box) throw new Error("Timeblock is not visible");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 65, { steps: 4 });
  await expect(block).not.toHaveAccessibleName(original);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(block).toHaveAccessibleName(original);
  const { time_blocks } = await api<TimeBlockListResponse>(
    `/time-blocks?from=${today.as_of_date}&to=${today.as_of_date}`,
  );
  expect(time_blocks.find((candidate) => candidate.id === id)?.start).toMatch(/^09:00/);
});

test("warning and error text have 4.5:1 contrast on actual light, dark and Nord surfaces", async ({
  page,
}) => {
  const settings = await api<AppSettingsResponse>("/settings");
  const ratio = (nodes: Element[], theme: string) => {
    if (nodes.length !== 1) throw new Error("Expected one attached status message");
    const element = nodes[0];
    const root = element.ownerDocument.documentElement;
    const actualTheme = root.classList.contains("nord")
      ? "nord"
      : root.classList.contains("dark")
        ? "dark"
        : "light";
    if (actualTheme !== theme) throw new Error(`Expected ${theme}, found ${actualTheme}`);
    const context = document.createElement("canvas").getContext("2d");
    if (!context) throw new Error("Canvas unavailable for CSS color conversion");
    const pixel = () => [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const paint = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    };
    const backgrounds: string[] = [];
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      backgrounds.push(getComputedStyle(ancestor).backgroundColor);
    }
    paint("white");
    for (const fill of backgrounds.reverse()) paint(fill);
    const before = pixel();
    paint(getComputedStyle(element).color);
    const after = pixel();
    const luminance = (channels: number[]) =>
      channels.reduce((sum, value, index) => {
        const linear = value / 255;
        return (
          sum +
          (linear <= 0.04045 ? linear / 12.92 : ((linear + 0.055) / 1.055) ** 2.4) *
            [0.2126, 0.7152, 0.0722][index]
        );
      }, 0);
    const levels = [luminance(before), luminance(after)].sort((a, b) => b - a);
    return (levels[0] + 0.05) / (levels[1] + 0.05);
  };
  await page.route(/\/api\/v1\/tasks\?/, (route) =>
    route.fulfill({
      status: 503,
      json: {
        request_id: "contrast-case",
        error: { code: "unavailable", message: "Read failed", retryable: true },
      },
    }),
  );
  try {
    for (const theme of ["light", "dark", "nord"] as const) {
      await api("/settings", "PATCH", { appearance: { ...settings.appearance, theme } });
      const task = await seedTask({ title: `Contrast source ${theme}` });
      await open(page, `/tasks/${task.id}`);
      const title = page.getByRole("textbox", { name: "Task title" });
      await expect
        .poll(() =>
          page
            .locator("html")
            .evaluate((el) =>
              el.classList.contains("nord")
                ? "nord"
                : el.classList.contains("dark")
                  ? "dark"
                  : "light",
            ),
        )
        .toBe(theme);
      await title.fill("My edit");
      await api(`/tasks/${task.id}`, "PATCH", {
        title: "A conflicting edit",
        expected_revision: task.revision,
      });
      const warning = page.getByText(/This task changed elsewhere/);
      await expect(warning).toBeVisible();
      expect(
        await warning.evaluateAll(ratio, theme),
        `${theme} warning contrast`,
      ).toBeGreaterThanOrEqual(4.5);
      // Keep the existing event stream: a cold navigation deliberately resyncs
      // the failing query and briefly replaces its first alert with a skeleton.
      const more = page.getByRole("button", { name: "More views", exact: true });
      if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
      await page.getByRole("link", { name: "Matrix", exact: true }).click();
      const error = main(page).getByRole("alert").filter({ hasText: "Read failed" });
      await expect(error).toBeVisible();
      expect(
        await error.evaluateAll(ratio, theme),
        `${theme} error contrast`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  } finally {
    await api("/settings", "PATCH", { appearance: settings.appearance });
  }
});

test("accent text, fills and focus rings keep their contrast for every swatch and for custom accents", async ({
  page,
}) => {
  await open(page, "/today");
  await expect(main(page).getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  // Custom accents can be any hex; these sit at the vivid edges of sRGB where clipping bites.
  const accents = [...ACCENT_SWATCHES, "#ff00cc", "#00c8a0", "#ff0000", "#00ff00", "#0000ff"];
  const failures = await page.evaluate((accentList) => {
    const root = document.documentElement;
    const original = {
      className: root.className,
      accent: root.style.getPropertyValue("--color-accent"),
    };
    const context = document.createElement("canvas").getContext("2d");
    if (!context) throw new Error("Canvas unavailable for CSS color conversion");
    const probe = document.body.appendChild(document.createElement("div"));
    // The painted pixel, after the browser has converted the accent-derived color to sRGB.
    const rgb = (token: string) => {
      probe.style.backgroundColor = `var(--color-${token})`;
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = getComputedStyle(probe).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3) as [number, number, number];
    };
    const luminance = (channels: number[]) =>
      channels.reduce((sum, value, index) => {
        const linear = value / 255;
        return (
          sum +
          (linear <= 0.04045 ? linear / 12.92 : ((linear + 0.055) / 1.055) ** 2.4) *
            [0.2126, 0.7152, 0.0722][index]
        );
      }, 0);
    const ratio = (a: number[], b: number[]) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (high + 0.05) / (low + 0.05);
    };
    const found: string[] = [];
    try {
      for (const theme of ["light", "dark", "nord"]) {
        root.classList.remove("dark", "nord");
        if (theme !== "light") root.classList.add(theme);
        for (const accent of accentList) {
          root.style.setProperty("--color-accent", accent);
          const surfaces = ["surface", "surface-secondary", "surface-tertiary"].map(rgb);
          const onAccent = rgb("on-accent-action");
          const tint = rgb("accent-action").map(
            (channel, index) => channel * 0.15 + surfaces[1][index] * 0.85,
          );
          const checks: [string, number, number][] = [
            ["label on button", ratio(onAccent, rgb("accent-action")), 4.5],
            ["label on hovered button", ratio(onAccent, rgb("accent-action-hover")), 4.5],
            ["label on accent-hover", ratio(onAccent, rgb("accent-hover")), 4.5],
            ...surfaces.flatMap((surface, index): [string, number, number][] => [
              [`link on surface ${index}`, ratio(rgb("accent-foreground"), surface), 4.5],
              [
                `hovered link on surface ${index}`,
                ratio(rgb("accent-foreground-hover"), surface),
                4.5,
              ],
            ]),
            ["link on its own tint", ratio(rgb("accent-foreground"), tint), 4.5],
            ["focus ring on surface", ratio(rgb("focus"), surfaces[0]), 3],
            ["button fill on surface", ratio(rgb("accent-action"), surfaces[0]), 3],
            ["button fill on raised surface", ratio(rgb("accent-action"), surfaces[1]), 3],
          ];
          for (const [name, value, minimum] of checks) {
            if (value < minimum) found.push(`${theme} ${accent} ${name}: ${value.toFixed(2)}`);
          }
        }
      }
    } finally {
      root.className = original.className;
      if (original.accent) root.style.setProperty("--color-accent", original.accent);
      else root.style.removeProperty("--color-accent");
      probe.remove();
    }
    return found;
  }, accents);
  expect(failures).toEqual([]);
});

test("bad bearer recovers the current tab without signing out another tab", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await open(other, "/today");
  await expect(main(other).getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await open(page, "/today", "deliberately-invalid-test-bearer");
  await expect(page.getByText(/this link no longer works/i)).toBeVisible();
  await expect(page).toHaveURL(/\/today$/);
  await other.reload();
  await expect(main(other).getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await open(page, "/today");
  await expect(main(page).getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await other.close();
});

test("phone nudge never covers navigation and the touch drawer exposes five missing views", async ({
  browser,
}) => {
  await seedTask({ title: "Nudge overdue phone case", due_date: "2000-01-01", priority: 1 });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await open(page, "/stats");
    await expect(page.getByRole("alert").filter({ hasText: /overdue/i })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Mobile navigation" });
    for (const name of ["Inbox", "Today", "Add task", "Upcoming", "Open navigation menu"]) {
      const target = nav.getByRole(
        name === "Open navigation menu" || name === "Add task" ? "button" : "link",
        { name },
      );
      await expect(target).toBeVisible();
      expect(
        await target.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
          );
        }),
      ).toBe(true);
    }
    for (const [name, path] of [
      ["Filters & Labels", "/filters"],
      ["Someday / Maybe", "/someday"],
      ["Completed", "/completed"],
      ["Cancelled", "/cancelled"],
      ["Quick Wins", "/dopamine-menu"],
    ]) {
      await nav.getByRole("button", { name: "Open navigation menu" }).tap();
      const drawer = page.getByRole("dialog");
      const more = drawer.getByRole("button", { name: "More views", exact: true });
      if ((await more.getAttribute("aria-expanded")) !== "true") await more.tap();
      await expect(drawer.getByRole("button", { name: "Collapse sidebar" })).toHaveCount(0);
      await drawer.getByRole("link", { name, exact: true }).tap();
      await expect(page).toHaveURL(`${server.baseUrl}${path}`);
      await expect(drawer).toBeHidden();
    }
  } finally {
    await context.close();
  }
});

test("AI URL prompt is only a draft with voice auto-send enabled", async ({ page }) => {
  let runs = 0;
  await page.route("**/api/v1/ai/config", async (route) => {
    const response = await route.fetch();
    const config = (await response.json()) as AiConfigResponse;
    await route.fulfill({
      response,
      json: {
        ...config,
        ai: {
          ...config.ai,
          enabled: true,
          provider: "openai",
          model: "test-model",
          auto_send: true,
        },
        credentials: { ...config.credentials, ai_provider: { present: true } },
      },
    });
  });
  await page.route(/\/api\/v1\/ai\/.*\/responses$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    runs += 1;
    await route.fulfill({
      status: 503,
      json: {
        request_id: "no-provider-call",
        error: { code: "unavailable", message: "Local test provider boundary", retryable: false },
      },
    });
  });
  const prompt = "Explicitly review this draft";
  await open(page, `/ai-chat?prompt=${encodeURIComponent(prompt)}`);
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(prompt);
  expect(runs).toBe(0);
  await page.getByRole("button", { name: /send/i }).click();
  await expect.poll(() => runs).toBe(1);
});
