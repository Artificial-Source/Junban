import AxeBuilder from "@axe-core/playwright";
import { expect, test as base } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type { MutationResponse, TaskListResponse } from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

const test = base.extend<{ owner: ServerContext; primary: string }>({
  // Desktop Safari emulates macOS even on Linux; ControlOrMeta follows the runner OS.
  primary: async ({ browserName }, use) => use(browserName === "webkit" ? "Meta" : "ControlOrMeta"),
  owner: async ({}, use) => {
    const owner = await startServer({
      seed: false,
      heavyPersona: process.env.JUNBAN_HEAVY_PERSONA,
    });
    try {
      await use(owner);
    } finally {
      await owner.cleanup();
    }
  },
});

async function create(owner: ServerContext, path: string, body: object) {
  const response = await fetch(`${owner.baseUrl}/api/v1/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.token}`,
      Origin: owner.baseUrl,
      "Idempotency-Key": randomUUID(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
  const receipt: MutationResponse = await response.json();
  return receipt.event.snapshot;
}

test("resolving a competing title edit keeps my unrelated priority and the other tab's title", async ({
  owner,
  page,
  context,
}) => {
  const task = await create(owner, "tasks", { title: "Book the meeting room", priority: 4 });
  if (task?.resource_type !== "task") throw new Error("Expected a created task");
  const url = appUrlWithToken(owner.baseUrl, owner.token, `/tasks/${task.task.id}`);
  const second = await context.newPage();
  await Promise.all([page.goto(url), second.goto(url)]);
  const title = page.getByRole("textbox", { name: "Task title" });
  const remoteTitle = second.getByRole("textbox", { name: "Task title" });
  await expect(title).toHaveValue("Book the meeting room");
  await expect(remoteTitle).toHaveValue("Book the meeting room");
  await title.fill("Book the east room");
  await page.getByRole("button", { name: "Priority P1" }).click();
  await remoteTitle.fill("Book the west room");
  await second.getByRole("button", { name: "Save changes" }).click();

  const save = page.getByRole("button", { name: "Save changes" });
  const latest = page.getByRole("button", { name: "Use latest values" });
  await expect(latest).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(title).toHaveValue("Book the east room");
  await latest.press("Enter");
  await expect(title).toHaveValue("Book the west room");
  await expect(page.getByRole("button", { name: "Priority P1", pressed: true })).toBeVisible();
  await save.press("Enter");
  await expect(second.getByRole("button", { name: "Priority P1", pressed: true })).toBeVisible();
  await second.reload();
  await expect(remoteTitle).toHaveValue("Book the west room");
  await expect(second.getByRole("button", { name: "Priority P1", pressed: true })).toBeVisible();
});

test("keyboard capture, Undo and Redo preserve the reviewed fields without changing its namesake", async ({
  owner,
  page,
  primary,
}) => {
  const title = "Approve binder proofs";
  const project = await create(owner, "projects", { name: "Printshop", color: "#305581" });
  const tag = await create(owner, "tags", { name: "presscheck", color: "#305581" });
  const other = await create(owner, "tasks", { title, priority: 4 });
  if (
    project?.resource_type !== "project" ||
    tag?.resource_type !== "tag" ||
    other?.resource_type !== "task"
  )
    throw new Error("Expected project, tag and task receipts");

  async function matchingTasks() {
    const response = await fetch(
      `${owner.baseUrl}/api/v1/tasks?${new URLSearchParams({ search: title })}`,
      {
        headers: { Authorization: `Bearer ${owner.token}` },
      },
    );
    expect(response.ok).toBe(true);
    const list: TaskListResponse = await response.json();
    return list.tasks;
  }

  await page.goto(appUrlWithToken(owner.baseUrl, owner.token, "/inbox"));
  const main = page.getByRole("main");
  await expect(main).toBeFocused();
  await page.keyboard.press(`${primary}+a`);
  const capture = page.getByRole("dialog", { name: "Quick Add" });
  const draft = capture.getByRole("textbox", { name: "Task", exact: true });
  await expect(draft).toBeFocused();
  await page.keyboard.insertText(`${title} 2031-10-14 p2 +Printshop #presscheck`);
  await expect(capture.getByRole("button", { name: /P2.*select p2/i })).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Added to Printshop", { exact: true })).toBeVisible();
  const saved = await matchingTasks();
  expect(saved).toHaveLength(2);
  const captured = saved.find((task) => task.id !== other.task.id);
  const reviewed = {
    title,
    priority: 2,
    due_date: "2031-10-14",
    project_id: project.project.id,
    tag_ids: [tag.tag.id],
  };
  expect(captured).toMatchObject(reviewed);

  await expect(main).toBeFocused();
  await page.keyboard.press(`${primary}+z`);
  await expect(page.getByText(/^Undone:/)).toBeVisible();
  expect(await matchingTasks()).toMatchObject([{ id: other.task.id, title, priority: 4 }]);
  await page.keyboard.press(`${primary}+Shift+z`);
  await expect(page.getByText(/^Redone:/)).toBeVisible();
  const restored = await matchingTasks();
  expect(restored).toHaveLength(2);
  expect(restored).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: other.task.id, title, priority: 4 }),
      expect.objectContaining({ ...reviewed, id: captured!.id }),
    ]),
  );

  await page.keyboard.press(`${primary}+k`);
  const search = page.getByRole("dialog", { name: "Search tasks" });
  await expect(search.getByRole("combobox")).toBeFocused();
  await page.keyboard.insertText(title);
  await expect(search.getByRole("option")).toHaveCount(2);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    results.violations.filter(({ impact }) => impact === "serious" || impact === "critical"),
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
});

test("dragging from a named board column can be undone without moving the destination card", async ({
  owner,
  page,
  primary,
}) => {
  if (!process.env.JUNBAN_HEAVY_PERSONA) {
    // Small CI counterpart to the generated persona's populated Launch board.
    const board = await create(owner, "projects", {
      name: "Launch board",
      view: "board",
      color: "#305581",
    });
    if (board?.resource_type !== "project") throw new Error("Expected board");
    for (const [name, title] of [
      ["Planned", "Prepare launch brief"],
      ["In progress", "Check launch dependencies"],
    ]) {
      const section = await create(owner, "sections", { project_id: board.project.id, name });
      if (section?.resource_type !== "section") throw new Error("Expected board column");
      await create(owner, "tasks", {
        project_id: board.project.id,
        section_id: section.section.id,
        title,
      });
    }
  }
  await page.goto(appUrlWithToken(owner.baseUrl, owner.token, "/today"));
  await page.getByRole("link", { name: "Launch board", exact: true }).click();
  const planned = page.getByRole("region", { name: "Planned board column" });
  const inProgress = page.getByRole("region", { name: "In progress board column" });
  const firstGrip = (lane: typeof planned) =>
    lane.getByRole("button", { name: /^Move task / }).first();
  await expect(firstGrip(planned)).toBeVisible();
  await expect(firstGrip(inProgress)).toBeVisible();
  // A moved card can sort beyond the first page in its new lane.
  const load = page.getByRole("button", { name: "Load more tasks" });
  const cards = page.getByRole("button", { name: /^Move task / });
  while (await load.isVisible()) {
    const before = await cards.count();
    await load.click();
    await expect.poll(() => cards.count()).toBeGreaterThan(before);
  }
  const moved = (await firstGrip(planned).getAttribute("aria-label"))!;
  const neighbor = (await firstGrip(inProgress).getAttribute("aria-label"))!;
  expect(moved).not.toBe(neighbor);
  const grip = (lane: typeof planned, name: string) =>
    lane.getByRole("button", { name, exact: true });
  await grip(planned, moved).dragTo(inProgress, { targetPosition: { x: 12, y: 12 } });
  await expect(grip(inProgress, moved)).toBeVisible();
  await expect(grip(inProgress, neighbor)).toBeVisible();
  await expect(grip(planned, moved)).toHaveCount(0);
  await page.keyboard.press(`${primary}+z`);
  await expect(grip(planned, moved)).toBeVisible();
  await page.reload();
  await expect(grip(planned, moved)).toBeVisible();
  await expect(grip(inProgress, neighbor)).toBeVisible();
  await expect(grip(inProgress, moved)).toHaveCount(0);
});
