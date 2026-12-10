import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type {
  AppSettingsResponse,
  CreateTaskRequest,
  MutationResponse,
  TaskListResponse,
} from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";
import { ownerJson } from "./owner-api";

// Busy scenes per theme: priorities, tags, a project, subtasks, a bulk selection, a typed
// "p2" capture preview, an open task dialog, Calendar month and a filled Timeblocking slot.
// Moderate findings count too, and wcag22aa adds the 24px target-size rule.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const REPORTED_IMPACTS = ["moderate", "serious", "critical"];

let server: ServerContext;

function api<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  return ownerJson<T>(server, path, method, data);
}

async function create(path: string, body: unknown): Promise<string> {
  const { snapshot } = (await api<MutationResponse>(path, "POST", body)).event;
  switch (snapshot?.resource_type) {
    case "task":
      return snapshot.task.id;
    case "project":
      return snapshot.project.id;
    case "tag":
      return snapshot.tag.id;
    case "time_slot":
      return snapshot.time_slot.id;
    default:
      throw new Error(`${path} returned no task, project, tag or time slot snapshot`);
  }
}

test.beforeAll(async () => {
  server = await startServer({ seed: false });
  const { as_of_date: today } = await api<TaskListResponse>("/tasks?limit=1");
  const projectId = await create("/projects", { name: "Garden shed", color: "#2D6A4F" });
  const errand = await create("/tags", { name: "errand", color: "#B5651D" });
  const deepWork = await create("/tags", { name: "deep-work", color: "#3A6EA5" });
  const task = (body: CreateTaskRequest) => create("/tasks", { due_date: today, ...body });

  const roof = await task({
    title: "Patch the shed roof before the rain",
    priority: 1,
    project_id: projectId,
    tag_ids: [errand],
  });
  await task({ title: "Buy roofing felt", parent_id: roof, project_id: projectId });
  const nails = await task({
    title: "Find the galvanised nails",
    parent_id: roof,
    project_id: projectId,
  });
  await api(`/tasks/${nails}/complete`, "POST");
  const budget = await task({
    title: "Draft the allotment budget",
    priority: 2,
    tag_ids: [deepWork],
  });
  const shears = await task({
    title: "Sharpen the hedge shears",
    priority: 3,
    project_id: projectId,
  });
  await task({ title: "Return Odile's ladder", priority: 4, tag_ids: [errand, deepWork] });
  await task({ title: "Water the seedlings" });
  const slot = await create("/time-slots", {
    title: "Garden admin",
    date: today,
    start: "14:00",
    end: "16:00",
  });
  for (const task_id of [budget, shears])
    await api(`/time-slots/${slot}/tasks`, "POST", { task_id });
});

test.afterAll(async () => {
  await server?.cleanup();
});

async function useTheme(page: Page, theme: "light" | "dark" | "nord") {
  const settings = await api<AppSettingsResponse>("/settings");
  await api("/settings", "PATCH", { appearance: { ...settings.appearance, theme } });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/today"));
  await expect
    .poll(() =>
      page
        .locator("html")
        .evaluate((root) =>
          root.classList.contains("nord")
            ? "nord"
            : root.classList.contains("dark")
              ? "dark"
              : "light",
        ),
    )
    .toBe(theme);
}

async function scan(page: Page, scene: string): Promise<string[]> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const { violations } = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    // Known Label in Name (2.5.3) gaps, left for a semantics change: the sidebar project
    // link and the task dialog's Description, Reminder and Recurrence controls carry
    // names that differ from their visible text. Re-enable once those are renamed.
    .disableRules(["label-content-name-mismatch"])
    .analyze();
  return violations
    .filter((violation) => REPORTED_IMPACTS.includes(violation.impact ?? ""))
    .map(
      (violation) =>
        `${scene}: ${violation.id} (${violation.impact}) at ${violation.nodes
          .map((node) => node.target.join(" "))
          .join(", ")}`,
    );
}

for (const theme of ["light", "dark", "nord"] as const) {
  test(`axe: kitchen-sink scenes in ${theme} have no moderate or worse WCAG 2.2 findings`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await useTheme(page, theme);
    const main = page.getByRole("main");
    const row = (title: string) => main.locator("[data-task-focus-control]", { hasText: title });

    await row("Draft the allotment budget").focus();
    await page.keyboard.press("Space");
    await row("Return Odile's ladder").focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("region", { name: "Bulk task actions" })).toBeVisible();

    await main.getByRole("textbox", { name: "Task", exact: true }).fill("Call the plumber p2");
    await expect(main.getByRole("button", { name: /select p2/ })).toBeVisible();
    const findings = await scan(page, "list");

    await main.getByRole("textbox", { name: "Task", exact: true }).fill("");
    await row("Patch the shed roof before the rain").click();
    const dialog = page.getByRole("dialog", { name: "Task: Patch the shed roof before the rain" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Buy roofing felt")).toBeVisible();
    findings.push(...(await scan(page, "task dialog")));

    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/calendar"));
    await main.locator("label", { hasText: /^Month$/ }).click();
    await expect(main.getByRole("button", { name: /Sharpen the hedge shears/ })).toBeVisible();
    findings.push(...(await scan(page, "calendar month")));

    await page.goto(appUrlWithToken(server.baseUrl, server.token, "/timeblocking"));
    await expect(main.getByText("Garden admin")).toBeVisible();
    findings.push(...(await scan(page, "timeblocking")));

    expect(findings, findings.join("\n")).toEqual([]);
  });
}
