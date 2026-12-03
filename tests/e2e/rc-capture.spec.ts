import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type {
  CatalogResponse,
  TaskListResponse,
  TemporalSettingsResponse,
} from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => {
  await server?.cleanup();
});

test.use({ timezoneId: "Pacific/Auckland", reducedMotion: "reduce", locale: "en-US" });

async function read<T>(resource: string): Promise<T> {
  const response = await fetch(`${server.baseUrl}/api/v1/${resource}`, {
    headers: { Authorization: `Bearer ${server.token}` },
  });
  expect(response.ok).toBe(true);
  return response.json();
}

async function openModal(page: Page) {
  await page
    .getByRole("navigation", { name: "Mobile navigation" })
    .getByRole("button", { name: "Add task" })
    .click();
  return page.getByRole("dialog", { name: "Quick Add" });
}

for (const surface of ["inline", "modal"] as const) {
  test(`${surface} saves the reviewed owner clock, spoken repeats and guide fields`, async ({
    page,
  }) => {
    const project = await fetch(`${server.baseUrl}/api/v1/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        Origin: server.baseUrl,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ name: "shopping", color: "#305581" }),
    });
    expect(project.ok).toBe(true);
    const { time_zone } = await read<TemporalSettingsResponse>("settings/temporal");
    if (surface === "modal") await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      appUrlWithToken(server.baseUrl, server.token, surface === "modal" ? "/calendar" : "/inbox"),
    );
    const form =
      surface === "modal"
        ? page.getByRole("dialog", { name: "Quick Add" })
        : page.getByRole("main");
    if (surface === "modal") await openModal(page);
    const input = form.getByRole("textbox", { name: "Task", exact: true });
    await input.fill("Buy milk tomorrow at 3pm p1 #groceries +shopping every day");
    const due = form.getByRole("button", { name: /^Due .*select at 3pm/i });
    await expect(due).toContainText(time_zone);
    await expect(due).toContainText(/3:00 PM|15:00/);
    await due.click();
    expect(
      await input.evaluate((field: HTMLInputElement) =>
        field.value.slice(field.selectionStart!, field.selectionEnd!),
      ),
    ).toBe("at 3pm");
    await expect(
      form.getByRole("button", { name: /Repeat: Daily.*select every day/i }),
    ).toBeVisible();
    await input.press("Enter");
    if (surface === "modal") await expect(form).toBeHidden();
    else await expect(input).toBeEmpty();

    if (surface === "modal") await openModal(page);
    await input.fill(
      String.raw`File \daily notes every 2 weeks ~1.5h /someday deadline 2031-11-02 at 4:30 pm`,
    );
    await expect(form.getByRole("button", { name: /Repeat: Every 2 weeks/ })).toBeVisible();
    await expect(form.getByText("Title: File daily notes")).toBeVisible();
    await input.press("Enter");
    if (surface === "modal") await expect(form).toBeHidden();
    else await expect(input).toBeEmpty();
    const [{ tasks, as_of_date }, catalog] = await Promise.all([
      read<TaskListResponse>("tasks"),
      read<CatalogResponse>("catalog"),
    ]);
    expect(tasks).toHaveLength(2);
    const tomorrow = new Date(`${as_of_date}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    expect(tasks.find((task) => task.title === "Buy milk")).toMatchObject({
      due_date: tomorrow.toISOString().slice(0, 10),
      due_time: { time: "15:00:00", time_zone },
      recurrence_rule: "daily",
      priority: 1,
      project_id: catalog.projects.find((p) => p.name === "shopping")!.id,
      tag_ids: [catalog.tags.find((tag) => tag.name === "groceries")!.id],
    });
    const notes = tasks.find((task) => task.title === "File daily notes")!;
    expect(notes).toMatchObject({
      recurrence_rule: "every 2 weeks",
      estimated_minutes: 90,
      someday: true,
    });
    expect(notes.due_date ?? null).toBeNull();
    const deadline = new Intl.DateTimeFormat("sv-SE", {
      timeZone: time_zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(deadline.format(new Date(notes.deadline!))).toBe("2031-11-02 16:30");
  });
}

test("a weekly template creates two independent recurring tasks with different variables", async ({
  page,
}) => {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/templates"));
  await page.getByRole("button", { name: "New Template" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Review agenda");
  await page.getByLabel("Title Template").fill("Prepare {{meeting}}");
  await page.getByLabel("Description (optional)").fill("Notes for {{meeting}}");
  const repeat = page.getByRole("button", { name: "Repeat", exact: true });
  await repeat.click();
  const picker = page.getByRole("dialog", { name: "Recurrence", exact: true });
  await picker.getByRole("button", { name: "Daily", exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Edit template Review agenda" }).click();
  await expect(repeat).toHaveText("Daily");
  await repeat.click();
  await expect(
    page.getByRole("button", { name: "Dismiss notification", includeHidden: true }),
  ).toHaveCount(0, { timeout: 15_000 });
  await expect(picker).toHaveScreenshot("template-repeat-picker.png");
  await picker.getByRole("button", { name: "Weekly", exact: true }).click();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(page.getByText("Weekly", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/calendar"));
  for (const meeting of ["Tuesday review", "Friday planning"]) {
    const modal = await openModal(page);
    await modal.getByRole("button", { name: "Templates", exact: true }).click();
    await modal.getByRole("button", { name: /Review agenda/ }).click();
    await modal.getByRole("textbox", { name: "meeting" }).fill(meeting);
    await modal.getByRole("button", { name: "Create task" }).click();
    await expect(modal).toBeHidden();
  }
  const { tasks } = await read<TaskListResponse>("tasks");
  expect(tasks).toHaveLength(2);
  expect(new Set(tasks.map((task) => task.id)).size).toBe(2);
  for (const meeting of ["Tuesday review", "Friday planning"]) {
    expect(tasks.find((task) => task.title === `Prepare ${meeting}`)).toMatchObject({
      description: `Notes for ${meeting}`,
      recurrence_rule: "weekly",
    });
  }
  const first = tasks.find((task) => task.title === "Prepare Tuesday review")!;
  const other = tasks.find((task) => task.id !== first.id)!;
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  const completed = page.waitForResponse(`${server.baseUrl}/api/v1/tasks/${first.id}/complete`);
  await page.getByRole("button", { name: `Complete task: ${first.title}`, exact: true }).click();
  expect((await completed).ok()).toBe(true);
  const pending = await read<TaskListResponse>("tasks?status=pending");
  const nextWeek = new Date(`${pending.as_of_date}T00:00:00Z`);
  nextWeek.setUTCDate(nextWeek.getUTCDate() + 7);
  expect(pending.tasks).toHaveLength(2);
  expect(pending.tasks).toContainEqual(other);
  const next = pending.tasks.find((task) => task.title === first.title)!;
  expect(next.id).not.toBe(first.id);
  expect(next).toMatchObject({
    due_date: nextWeek.toISOString().slice(0, 10),
    recurrence_rule: "weekly",
  });
});
