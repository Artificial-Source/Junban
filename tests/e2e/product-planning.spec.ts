import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type {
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

async function owner<T>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(`${server.baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  expect(response.ok, `${method} ${path}: ${response.status}`).toBe(true);
  return response.json();
}

async function createTask(body: object) {
  const { event } = await owner<MutationResponse>("/tasks", "POST", body);
  if (event.snapshot?.resource_type !== "task") throw new Error("No task in create receipt");
  return event.snapshot.task;
}

async function open(page: Page, path: string) {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, path));
}

test("Escape discards an unsaved description before a later due-date save", async ({ page }) => {
  const task = await createTask({ title: "Book the room", description: "Keep this description" });
  await open(page, "/inbox");
  const openDetails = page.getByRole("button", { name: `Edit task: ${task.title}` });
  await openDetails.click();
  const panel = page.getByRole("dialog", { name: `Task: ${task.title}` });
  await panel.getByRole("button", { name: "Edit description", exact: true }).click();
  await panel.getByRole("textbox", { name: "Edit description" }).fill("Discard this edit");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await openDetails.click();
  await panel.locator("#task-due-date").fill("2027-02-01");
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect
    .poll(() => owner<TaskDto>(`/tasks/${task.id}`))
    .toMatchObject({
      due_date: "2027-02-01",
      description: "Keep this description",
    });
});

test("the short-month successor keeps its anchor through edit, completion and Undo", async ({
  page,
}) => {
  const first = await createTask({
    title: "Close the books",
    due_date: "2027-01-31",
    recurrence_rule: "monthly",
  });
  await owner<MutationResponse>(`/tasks/${first.id}/complete`, "POST");
  const list = await owner<TaskListResponse>("/tasks?status=pending");
  const february = list.tasks.find((task) => task.due_date === "2027-02-28")!;
  expect(february).toBeTruthy();
  await open(page, `/tasks/${february.id}`);
  const recurrence = page.getByRole("button", { name: "Recurrence", exact: true });
  await expect(page.getByText(/Every month on the 31st/)).toBeVisible();
  await expect(page.locator('[aria-label^="Next possible dates:"]')).toHaveAttribute(
    "aria-label",
    /Mar 31.*Apr 30.*May 31/,
  );
  expect((await owner<TaskDto>(`/tasks/${february.id}`)).revision).toBe(february.revision);
  expect(
    (await owner<TaskListResponse>("/tasks?status=pending")).tasks.map(({ id }) => id),
  ).toEqual([february.id]);
  await recurrence.press("Enter");
  const picker = page.getByRole("dialog", { name: "Recurrence", exact: true });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(recurrence).toBeFocused();

  await page.getByRole("textbox", { name: "Task title" }).fill("Close the month");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Task updated", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Complete task: Close the month", exact: true }).click();
  await expect
    .poll(async () =>
      (await owner<TaskListResponse>("/tasks?status=pending")).tasks.map(
        ({ due_date }) => due_date,
      ),
    )
    .toEqual(["2027-03-31"]);
  const completion = page.getByText("Task completed", { exact: true }).locator("..");
  await completion.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(async () => (await owner<TaskDto>(`/tasks/${february.id}`)).status)
    .toBe("pending");
  expect((await owner<TaskDto>(`/tasks/${february.id}`)).title).toBe("Close the month");
  expect(
    (await owner<TaskListResponse>("/tasks?status=pending")).tasks.map(({ id }) => id),
  ).toEqual([february.id]);
  await expect(page.getByText(/Every month on the 31st/)).toBeVisible();
});

test("a reminder that falls due shows a toast and is settled as delivered", async ({ page }) => {
  const task = await createTask({ title: "Call the venue back" });
  await open(page, "/inbox");
  await expect(page.getByRole("button", { name: `Edit task: ${task.title}` })).toBeVisible();

  // Schedule from the server's own clock, a few seconds ahead, while the page is open.
  const date = (await fetch(`${server.baseUrl}/api/v1/health`)).headers.get("date");
  const remindAt = new Date(Date.parse(date!) + 5_000).toISOString();
  await owner<MutationResponse>(`/tasks/${task.id}/reminders/reschedule`, "POST", {
    remind_at: remindAt,
  });

  const toastLink = page.getByRole("link", { name: "Open", exact: true });
  await expect(toastLink).toHaveAttribute("href", new RegExp(`/tasks/${task.id}(?:[?#]|$)`), {
    timeout: 15_000,
  });
  await expect(toastLink.locator("..")).toContainText(task.title);
  await expect
    .poll(async () => {
      const { reminders } = await owner<ReminderListResponse>(`/tasks/${task.id}/reminders`);
      return reminders.map(({ remind_at, state, terminal_channel }) => ({
        remind_at: Date.parse(remind_at),
        state,
        terminal_channel,
      }));
    })
    .toEqual([{ remind_at: Date.parse(remindAt), state: "delivered", terminal_channel: "in_app" }]);
  const [delivered] = (await owner<ReminderListResponse>(`/tasks/${task.id}/reminders`)).reminders;
  expect(Date.parse(delivered!.updated_at)).toBeGreaterThanOrEqual(Date.parse(remindAt));
});

test("Move all to today is one change, and Undo returns each task to its own overdue date", async ({
  page,
}) => {
  const { as_of_date: today } = await owner<TaskListResponse>("/tasks?view=today");
  const daysAgo = (days: number) => {
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - days);
    return date.toISOString().slice(0, 10);
  };
  const older = await createTask({ title: "Renew the passport", due_date: daysAgo(9) });
  const newer = await createTask({ title: "Call the plumber", due_date: daysAgo(2) });
  const dueDates = async () => [
    (await owner<TaskDto>(`/tasks/${older.id}`)).due_date,
    (await owner<TaskDto>(`/tasks/${newer.id}`)).due_date,
  ];

  await open(page, "/today");
  await page.getByRole("button", { name: "Move all to today", exact: true }).click();
  await expect(page.getByText("2 tasks updated", { exact: true })).toBeVisible();
  await expect.poll(dueDates).toEqual([today, today]);
  await expect(page.locator("#overdue-heading")).toBeHidden();

  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toHaveCount(1);
  await undo.click();
  await expect.poll(dueDates).toEqual([older.due_date, newer.due_date]);
  await expect(page.locator("#overdue-heading")).toBeVisible();
});

test.describe("local reminder", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    timezoneId: "America/New_York",
  });
  test("tomorrow snoozes to 09:00 across spring DST without changing the due date", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2026-03-07T17:00:00Z"));
    const task = await createTask({ title: "Move the reminder only", due_date: "2026-03-05" });
    await owner<MutationResponse>(`/tasks/${task.id}/reminders/reschedule`, "POST", {
      remind_at: "2026-03-06T11:00:00Z",
    });
    await open(page, `/tasks/${task.id}`);
    await page.getByRole("button", { name: "Edit reminder", exact: true }).tap();
    const group = page.getByRole("group", { name: "Snooze reminder" });
    await expect(page.getByText("Times shown in America/New_York.")).toBeVisible();
    await group.getByRole("button", { name: /^Tomorrow/ }).tap();
    await expect(page.getByText(/The due date hasn’t changed/)).toBeVisible();
    const updated = await owner<TaskDto>(`/tasks/${task.id}`);
    expect(Date.parse(updated.remind_at!)).toBe(Date.parse("2026-03-08T13:00:00Z"));
    expect(updated.due_date).toBe(task.due_date);
    await page.reload();
    await expect(page.getByRole("button", { name: "Edit reminder", exact: true })).toBeVisible();
    expect((await owner<TaskDto>(`/tasks/${task.id}`)).due_date).toBe(task.due_date);
  });
});

async function swipeToNext(page: Page, track: Locator) {
  const trackBounds = await track.boundingBox();
  if (!trackBounds) throw new Error("Scrolling lane is not visible");
  const { x, y, width } = trackBounds;
  const client = await page.context().newCDPSession(page);
  try {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: x + width - 15, y: y + 75 }],
    });
    for (let i = 1; i <= 8; i++) {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x + width - 15 - ((width - 30) * i) / 8, y: y + 75 }],
      });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await client.detach();
  }
}

test.describe("phone planning lanes", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    timezoneId: "UTC",
  });
  test("Week starts at selected Wednesday across a year boundary and can reach its last day", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2026-12-30T12:00:00Z"));
    const title =
      "A long ordinary task title that should wrap comfortably inside the narrow calendar day";
    await createTask({ title, due_date: "2026-12-30" });
    await page.setViewportSize({ width: 320, height: 780 });
    let refuseRange = true;
    await page.route(/\/api\/v1\/calendar\/tasks\?/, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      if (!refuseRange || query.get("from") === query.get("to")) return route.continue();
      refuseRange = false;
      await route.fulfill({
        status: 503,
        json: {
          request_id: "test-range",
          error: { code: "unavailable", message: "Calendar range unavailable", retryable: false },
        },
      });
    });
    await open(page, "/calendar");
    await expect(page.getByRole("radio", { name: "Week", exact: true })).toBeChecked();
    const rangeError = page.getByRole("alert").filter({ hasText: "Calendar range unavailable" });
    await expect(rangeError).toBeVisible();
    await rangeError.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(rangeError).toBeHidden();
    const track = page.getByRole("region", { name: "Calendar week" });
    const selected = track.getByRole("region", { name: /Wednesday, December 30, 2026/ });
    await expect(selected).toBeInViewport({ ratio: 0.9 });
    const task = selected.getByRole("button", { name: `Open task: ${title}`, exact: true });
    await task.tap();
    await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue(title);
    await page.keyboard.press("Escape");
    await expect(task).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.setViewportSize({ width: 390, height: 844 });
    const last = track.getByRole("region").last();
    const lastDate = last.getByRole("button");
    await track.focus();
    for (let attempt = 0; attempt < 20; attempt++) {
      await page.keyboard.press("Tab");
      if (await lastDate.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(lastDate).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 0.85 });
    await page.keyboard.press("Enter");
    await expect(track).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Jan.*2027/ })).toBeVisible();
  });

  test("Board peeks at the next column, stays scrolled after a live edit and can move to the empty lane", async ({
    page,
  }) => {
    const project = await owner<MutationResponse>("/projects", "POST", {
      name: "Packing",
      color: "#3366ff",
      view: "board",
    });
    const projectId = project.event.affected.project_ids![0]!;
    const section = await owner<MutationResponse>("/sections", "POST", {
      name: "Ready",
      project_id: projectId,
    });
    const sectionId = section.event.affected.section_ids![0]!;
    const task = await createTask({
      title: "Pack an umbrella",
      section_id: sectionId,
      project_id: projectId,
    });
    await open(page, `/projects/${projectId}/board`);
    const board = page.getByRole("region", { name: "Packing board" });
    const noSection = board.getByRole("region", { name: "No Section board column" });
    const ready = board.getByRole("region", { name: "Ready board column" });
    await expect(noSection.getByText("No tasks in this column.")).toBeVisible();
    await expect(board).toHaveAccessibleDescription("Scroll for more columns.");
    await expect(ready).toBeInViewport({ ratio: 0.05 });
    await swipeToNext(page, board);
    await expect(ready).toBeInViewport({ ratio: 0.85 });
    const scrolled = await board.evaluate((node) => node.scrollLeft);
    expect(scrolled).toBeGreaterThan(0);
    await owner<MutationResponse>(`/tasks/${task.id}`, "PATCH", { title: "Pack two umbrellas" });
    const move = ready.getByRole("button", { name: "Move task Pack two umbrellas" });
    await expect(move).toBeVisible();
    expect(await board.evaluate((node) => node.scrollLeft)).toBe(scrolled);
    await move.tap();
    await page.getByRole("menuitem", { name: "No Section", exact: true }).tap();
    await expect(
      noSection.getByRole("button", { name: "Open task: Pack two umbrellas" }),
    ).toBeVisible();
    await expect(
      noSection.getByRole("button", { name: "Move task Pack two umbrellas" }),
    ).toBeFocused();
    expect((await owner<TaskDto>(`/tasks/${task.id}`)).section_id ?? null).toBeNull();

    const single = await owner<MutationResponse>("/projects", "POST", {
      name: "Single",
      color: "#3366ff",
      view: "board",
    });
    await page.setViewportSize({ width: 320, height: 780 });
    await open(page, `/projects/${single.event.affected.project_ids![0]}/board`);
    const onlyBoard = page.getByRole("region", { name: "Single board" });
    const onlyLane = onlyBoard.getByRole("region", { name: "No Section board column" });
    await expect(onlyLane.getByText("Add a task to this project to get started.")).toBeVisible();
    await expect(onlyBoard).not.toHaveAttribute("aria-describedby", /.+/);
    const sizes = await onlyBoard.evaluate((node) => [node.clientWidth, node.scrollWidth]);
    expect(sizes[0]).toBe(sizes[1]);
  });
});
