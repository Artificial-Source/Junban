import { expect, test, type Page } from "@playwright/test";
import type { MutationResponse, TaskDto, TaskListResponse } from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";
import { ownerJson } from "./owner-api";

test.use({ timezoneId: "UTC" });

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => {
  await server?.cleanup();
});

const title = "Check the packing list";
const complete = `Complete task: ${title}`;
const controls = [
  ["Matrix", "/matrix", complete],
  ["Board", "/board", complete],
  ["Calendar", "/calendar", complete],
  ["Quick Wins", "/dopamine-menu", complete],
  ["Frog", "/dopamine-menu", "Complete frog task"],
  ["Time slot", "/timeblocking", `Complete ${title}`],
] as const;

async function openTask(page: Page, path: string) {
  const { as_of_date: today } = await ownerJson<TaskListResponse>(server, "/tasks?limit=1");
  await page.clock.setFixedTime(new Date(`${today}T12:00:00Z`));
  let projectId: string | undefined;
  if (path === "/board") {
    const project = await ownerJson<MutationResponse>(server, "/projects", "POST", {
      name: "Packing",
      view: "board",
      color: "#3366ff",
    });
    projectId = project.event.affected.project_ids![0]!;
    path = `/projects/${projectId}/board`;
  }
  const { event } = await ownerJson<MutationResponse>(server, "/tasks", "POST", {
    title,
    project_id: projectId,
    due_date: today,
    dread: 4,
    priority: 3,
  });
  const id = event.affected.task_ids![0]!;
  if (path === "/timeblocking") {
    const slot = await ownerJson<MutationResponse>(server, "/time-slots", "POST", {
      title: "Preparation",
      date: today,
      start: "14:00",
      end: "16:00",
    });
    await ownerJson(server, `/time-slots/${slot.event.affected.time_slot_ids![0]}/tasks`, "POST", {
      task_id: id,
    });
  }
  await page.goto(appUrlWithToken(server.baseUrl, server.token, path));
  return `/tasks/${id}`;
}

for (const [view, path, name] of controls) {
  test(`${view} Complete cannot reverse a concurrent completion`, async ({ page }) => {
    if (view === "Frog") {
      await ownerJson(server, "/settings", "PATCH", { fields: { eat_the_frog_enabled: true } });
    }
    const task = await openTask(page, path);
    const button = page.getByRole("button", { name, exact: true });
    await expect(button).toBeEnabled();

    // Commit through a second client between the click and its first task request.
    // Both the browser request and the conflicting write reach the real owner.
    const url = `${server.baseUrl}/api/v1${task}`;
    await page.route(
      (request) => request.href === url || request.href.startsWith(`${url}/`),
      async (route) => {
        await ownerJson(server, `${task}/complete`, "POST");
        await route.continue();
      },
      { times: 1 },
    );
    const write = page.waitForResponse(
      (r) => r.url() === `${url}/complete` || r.url() === `${url}/uncomplete`,
    );
    await button.click();
    const response = await write;
    expect((await ownerJson<TaskDto>(server, task)).status).toBe("completed");
    expect(response.url()).toBe(`${url}/complete`);
    expect(response.status()).toBe(409);
  });
}

test("Calendar reflects a completed task and lets the user explicitly reopen it", async ({
  page,
}) => {
  const task = await openTask(page, "/calendar");
  const button = page.getByRole("button", { name: complete, exact: true });
  await button.click();
  await expect.poll(async () => (await ownerJson<TaskDto>(server, task)).status).toBe("completed");
  const reopen = page.getByRole("button", { name: `Mark task incomplete: ${title}`, exact: true });
  await expect(reopen).toBeEnabled();
  await reopen.click();
  await expect.poll(async () => (await ownerJson<TaskDto>(server, task)).status).toBe("pending");
  await expect(button).toBeEnabled();
});
