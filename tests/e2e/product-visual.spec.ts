import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { CreateTaskRequest, MutationResponse, TaskListResponse } from "../../src/ui/api/types";
import type { components } from "../../src/ui/api/generated";
import { appUrlWithToken, pinAutomaticBackups, startServer, type ServerContext } from "./fixtures";

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
// Keep browser dates stable; the seeded calendar and monthly schedule use exact civil dates.
const CLOCK = new Date("2090-07-20T10:30:00Z");
const WEEK_TASK = "Review the community garden accessibility checklist";
const REPEATING_TASK = "Close the bookkeeping for the month";
const FIXTURE_PROJECT = "Community garden";
const OPTIONS = { animations: "disabled", caret: "hide", scale: "css" } as const;

type Theme = "light" | "dark" | "nord";
let workspace: ServerContext;
let projectId: string;

type SeedBodies = {
  "/projects": components["schemas"]["CreateProjectRequest"];
  "/sections": components["schemas"]["CreateSectionRequest"];
  "/tasks": CreateTaskRequest;
} & {
  [
    path: `/tasks/${string}/reminders/reschedule`
  ]: components["schemas"]["RescheduleReminderRequest"];
};

async function fixtureRequest(server: ServerContext, path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${server.baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      ...(body === undefined
        ? {}
        : { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Fixture ${method} ${path}: HTTP ${response.status}: ${detail.slice(0, 512)}`);
  }
  return response;
}

async function create<Path extends keyof SeedBodies>(
  path: Path,
  body: SeedBodies[Path],
  server = workspace,
) {
  const response = await fixtureRequest(server, path, "POST", body);
  return ((await response.json()) as MutationResponse).event.snapshot;
}

test.beforeAll(async () => {
  workspace = await startServer({ artifact: "qa", seed: false });
  const project = await create("/projects", {
    name: FIXTURE_PROJECT,
    color: "#2D6A4F",
    view: "board",
  });
  if (project?.resource_type !== "project") throw new Error("Project seed omitted its snapshot");
  projectId = project.project.id;
  const section = await create("/sections", { name: "In progress", project_id: projectId });
  if (section?.resource_type !== "section") throw new Error("Section seed omitted its snapshot");
  await create("/tasks", {
    title: WEEK_TASK,
    due_date: "2090-07-20",
    project_id: projectId,
    section_id: section.section.id,
  });
  const recurring = await create("/tasks", {
    title: REPEATING_TASK,
    due_date: "2091-01-31",
    recurrence_rule: "monthly",
  });
  if (recurring?.resource_type !== "task") throw new Error("Task seed omitted its snapshot");
  await create(`/tasks/${recurring.task.id}/reminders/reschedule`, {
    remind_at: "2091-01-30T10:00:00Z",
  });
  await create("/tasks", { title: "Bring reusable bags" });
});

test.afterAll(async () => {
  await workspace?.cleanup();
});

async function open(
  page: Page,
  theme: Theme,
  path: string,
  {
    server = workspace,
    showNudge = false,
    liveDate,
    pristine = false,
  }: {
    server?: ServerContext | null;
    showNudge?: boolean;
    liveDate?: string;
    pristine?: boolean;
  } = {},
) {
  await page.clock.setFixedTime(liveDate ? new Date(`${liveDate}T10:30:00Z`) : CLOCK);
  if (server && !pristine) {
    const response = await fixtureRequest(server, "/settings");
    const settings = (await response.json()) as components["schemas"]["AppSettingsResponse"];
    const patch: components["schemas"]["PatchSettingsRequest"] = {
      appearance: { ...settings.appearance, theme },
      features: { ...settings.features, nudges_enabled: showNudge },
    };
    await fixtureRequest(server, "/settings", "PATCH", patch);
  }
  // The QA captures must not depend on network fonts, providers, or remote docs.
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === (server ?? workspace).baseUrl
      ? route.continue()
      : route.abort(),
  );
  if (path === "/today" && !liveDate) {
    // Only fix the date caption in the empty Today comparators. Keep the real
    // task selection, and never intercept the seeded production README scene.
    await page.route("**/api/v1/tasks?*", async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() !== "GET" || url.searchParams.get("view") !== "today") {
        await route.fallback();
        return;
      }
      const response = await route.fetch();
      const json = (await response.json()) as TaskListResponse;
      expect(json.tasks).toHaveLength(0);
      await route.fulfill({
        response,
        json: { ...json, as_of_date: CLOCK.toISOString().slice(0, 10) },
      });
    });
  }
  await page.goto(
    server ? appUrlWithToken(server.baseUrl, server.token, path) : workspace.baseUrl + path,
  );
  if (theme !== "light") {
    await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${theme}\\b`));
  }
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  if (process.env.CAPTURE_PRODUCT_VISUAL === "1") {
    await page.screenshot({ ...OPTIONS, path: info.outputPath(`${name}.png`) });
  } else {
    // These are new product snapshots, not historical preservation authorities.
    await expect(page).toHaveScreenshot(`${name}.png`, {
      ...OPTIONS,
      maxDiffPixelRatio: 0.01,
      threshold: 0.2,
    });
  }
}

const taskEntry = (root: Page | Locator) =>
  root.getByRole("textbox", { name: "Task", exact: true });
const main = (page: Page) => page.getByRole("main");

async function noPageOverflow(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(page.viewportSize()!.width);
}

async function settings(page: Page, label: string) {
  await open(page, "light", "/inbox");
  await expect(main(page).getByText("Bring reusable bags", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("button", { name: new RegExp(`^${label}\\b`) }).click();
  await expect(dialog.getByRole("heading", { name: label, exact: true }).first()).toBeVisible();
  return dialog;
}

test("connection instructions collapsed then expanded by keyboard", async ({ page }, info) => {
  await open(page, "light", "/", { server: null });
  const selfHosted = page.getByText("Running Junban yourself?", { exact: true });
  const placeholder = page.getByText("http://127.0.0.1:4219/#access_token=TOKEN", { exact: true });
  await expect(selfHosted).toBeVisible();
  await expect(placeholder).toBeHidden();
  await capture(page, info, "connection-desktop-light");
  await selfHosted.focus();
  await page.keyboard.press("Enter");
  await expect(placeholder).toBeVisible();
  await capture(page, info, "connection-expanded-desktop-light");
});

test("a pristine Today teaches inline entry without opening a modal", async ({ page }, info) => {
  const pristine = await startServer({ artifact: "qa", seed: false, newProfile: true });
  try {
    const nudges = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/api/v1/nudges"),
    );
    await open(page, "light", "/today", { server: pristine, pristine: true });
    const card = main(page).getByText("Start with one task", { exact: true });
    const example = main(page).getByRole("button", { name: "Return library books tomorrow p2" });
    await expect(card).toBeVisible();
    // A new workspace does not remind its owner that an empty Today is empty.
    expect((await nudges).ok()).toBe(true);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await capture(page, info, "pristine-today-desktop-light");
    await example.focus();
    await page.keyboard.press("Enter");
    await expect(taskEntry(main(page))).toBeFocused();
    await expect(taskEntry(main(page))).toHaveValue("Return library books tomorrow p2");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await pristine.cleanup();
  }
});

test("seeded production Today shows the tasks for a real project day", async ({ page }, info) => {
  test.skip(process.env.CAPTURE_PRODUCT_VISUAL !== "1", "Dated README capture, not a golden");
  const production = await startServer({ artifact: "production", seed: false });
  try {
    const response = await fixtureRequest(production, "/tasks?view=today&limit=1");
    const { as_of_date: today } = (await response.json()) as TaskListResponse;
    const project = await create(
      "/projects",
      { name: FIXTURE_PROJECT, color: "#2D6A4F" },
      production,
    );
    if (project?.resource_type !== "project") throw new Error("Project seed omitted its snapshot");
    const tasks: CreateTaskRequest[] = [
      {
        title: "Confirm pickup with the tool library",
        priority: 1,
        due_time: { time: "11:00", time_zone: "UTC" },
        estimated_minutes: 15,
      },
      { title: "Send the workday agenda to volunteers", priority: 2, estimated_minutes: 25 },
      { title: "Mark accessible paths on the garden map", priority: 2, estimated_minutes: 40 },
      { title: "Buy labels for the seed trays", priority: 3, estimated_minutes: 20 },
      { title: "Check which beds need watering", estimated_minutes: 15 },
    ];
    for (const task of tasks) {
      await create(
        "/tasks",
        { ...task, project_id: project.project.id, due_date: today },
        production,
      );
    }
    await open(page, "light", "/today", { server: production, liveDate: today });
    for (const { title } of tasks) {
      await expect(main(page).getByText(title, { exact: true })).toBeInViewport();
    }
    await expect(page.getByText("Nothing scheduled for today", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Start with one task", { exact: true })).toHaveCount(0);
    const more = page.getByRole("button", { name: "More views", exact: true });
    // Always collapse the disclosure by pointer, even on a fresh profile.
    if ((await more.getAttribute("aria-expanded")) === "false") await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await main(page).getByRole("heading", { name: "Today", exact: true }).hover();
    await expect(page.locator("main:focus-visible")).toHaveCount(0);
    await capture(page, info, "today-desktop-light-readme");
  } finally {
    await production.cleanup();
  }
});

test("the workspace keeps its rows when live updates pause", async ({ page }, info) => {
  await open(page, "light", "/inbox");
  await page.route("**/api/v1/events?*", (route) => route.abort("connectionreset"));
  // Reload after installing the transport fault so it applies from the first SSE connection.
  await page.reload();
  await expect(page.getByRole("status").getByText(/live updates paused/i)).toBeVisible();
  await expect(main(page).getByText("Bring reusable bags", { exact: true })).toBeVisible();
  await capture(page, info, "live-updates-paused-desktop-light");
});

test("checking a downloaded backup and opening the restore confirmation are separate", async ({
  page,
}, info) => {
  await pinAutomaticBackups(page, "2090-07-20");
  const dialog = await settings(page, "Data");
  const downloadEvent = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Create backup", exact: true }).click();
  const download = await downloadEvent;
  const file = info.outputPath("fixture.junban-backup");
  await download.saveAs(file);
  const checkFile = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: /check a backup/i }).click();
  await (await checkFile).setFiles(file);
  await expect(dialog.getByText(/backup checked/i)).toBeVisible();
  await capture(page, info, "backup-checked-desktop-light");
  const restore = dialog.getByRole("button", { name: /restore a backup/i });
  const restoreFile = page.waitForEvent("filechooser");
  await restore.click();
  await (await restoreFile).setFiles(file);
  const confirmation = page.getByRole("alertdialog", { name: "Restore a backup?" });
  await expect(confirmation).toHaveAccessibleDescription(/replace your tasks and settings/i);
  const cancel = confirmation.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await capture(page, info, "backup-restore-cancel-desktop-light");
  await page.keyboard.press("Enter");
  await expect(confirmation).toBeHidden();
  await expect(restore).toBeFocused();
});

test("the task editor shows the recurrence and device-local snooze options", async ({
  page,
}, info) => {
  await open(page, "light", "/inbox");
  await main(page)
    .getByRole("button", { name: `Edit task: ${REPEATING_TASK}` })
    .click();
  const detail = page.getByRole("dialog", { name: `Task: ${REPEATING_TASK}` });
  await expect(detail.getByText(/next:.*feb.*mar.*apr/i)).toBeVisible();
  await detail.getByRole("button", { name: "Edit reminder", exact: true }).click();
  await expect(detail.getByRole("button", { name: /next monday/i })).toBeVisible();
  await expect(detail.getByText(/times shown in UTC/i)).toBeVisible();
  await capture(page, info, "recurrence-snooze-desktop-light");
});

async function draftCorrection(page: Page, editor: Locator, tap = false) {
  const title = "Return library books";
  const field = taskEntry(editor);
  await field.fill(`${title} 2090-07-21 p2`);
  await expect(editor.getByText(`Title: ${title}`, { exact: true })).toBeVisible();
  const keep = editor.getByRole("button", { name: /keep .*p2.* as text/i });
  if (tap) await keep.tap();
  else {
    await keep.focus();
    await page.keyboard.press("Space");
  }
  await expect(field).toBeFocused();
  await expect(editor.getByText(`Title: ${title} p2`, { exact: true })).toBeVisible();
  await expect(editor.getByText(`${title} p2`, { exact: true })).toHaveCount(0);
}

test("inline Today shows the corrected title before adding", async ({ page }, info) => {
  await open(page, "light", "/today");
  await draftCorrection(page, main(page));
  await capture(page, info, "inline-today-correction-desktop-light");
});

test("Extensions shows a keyboard-reachable author guide without enabling anything", async ({
  page,
}, info) => {
  const dialog = await settings(page, "Extensions");
  const link = dialog.getByRole("link", { name: "Make a plugin with AI", exact: true });
  await expect(link).toHaveAttribute("href", /\/plugin-authoring-for-ai\.md$/);
  await link.focus();
  await expect(link).toBeFocused();
  await capture(page, info, "extensions-author-guide-desktop-light");
});

async function swipeLeft(page: Page, region: Locator) {
  const box = await region.boundingBox();
  if (!box) throw new Error("Cannot swipe an invisible lane");
  const client = await page.context().newCDPSession(page);
  const y = Math.round(box.y + Math.min(box.height / 2, 90));
  const x = Math.round(box.x + box.width * 0.8);
  try {
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 6; step++) {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: Math.round(x - box.width * step * 0.1), y }],
      });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await client.detach();
  }
}

test.describe("phone", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test("uncertain save keeps the draft and the five navigation targets", async ({ page }, info) => {
    await open(page, "dark", "/inbox");
    await page.route("**/api/v1/tasks/capture", (route) =>
      route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback(),
    );
    const field = taskEntry(main(page));
    const draft = "Buy a bicycle light";
    await field.fill(draft);
    await main(page).getByRole("button", { name: "Add task", exact: true }).tap();
    await expect(
      main(page)
        .getByRole("alert")
        .filter({ hasText: /couldn.t confirm/i }),
    ).toBeVisible();
    await expect(field).toHaveValue(draft);
    const nav = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(nav.getByRole("link").or(nav.getByRole("button"))).toHaveCount(5);
    await noPageOverflow(page);
    await capture(page, info, "save-unconfirmed-mobile-dark");
  });

  test("a real nudge fits above the five mobile navigation targets", async ({ page }, info) => {
    await open(page, "dark", "/inbox", { showNudge: true });
    const toast = page.getByRole("alert").filter({ hasText: "Nothing scheduled for today" });
    const nav = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(toast).toBeInViewport();
    const targets = nav.getByRole("link").or(nav.getByRole("button"));
    expect(
      await targets.evaluateAll((elements) =>
        elements.map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }),
      ),
    ).toEqual([true, true, true, true, true]);
    await expect
      .poll(async () => {
        const toastBox = await toast.boundingBox();
        const navBox = await nav.boundingBox();
        return toastBox && navBox ? toastBox.y + toastBox.height - navBox.y : Infinity;
      })
      .toBeLessThanOrEqual(0);
    await capture(page, info, "nudge-above-navigation-mobile-dark");
    await toast.getByRole("button", { name: "Dismiss", exact: true }).tap();
    await expect(toast).toBeHidden();
  });

  test("More opens in the phone menu while projects stay reachable", async ({ page }, info) => {
    await open(page, "dark", "/inbox");
    await page.getByRole("button", { name: /open navigation menu/i }).tap();
    const menu = page.getByRole("dialog", { name: /navigation|menu/i });
    const more = menu.getByRole("button", { name: "More views", exact: true });
    if ((await more.getAttribute("aria-expanded")) !== "true") await more.tap();
    await expect(menu.getByRole("link", { name: "Calendar", exact: true })).toBeVisible();
    await expect(menu.getByRole("link", { name: FIXTURE_PROJECT, exact: true })).toBeVisible();
    await capture(page, info, "more-views-mobile-dark");
  });

  test("modal Quick Add uses the same touch correction", async ({ page }, info) => {
    // Calendar has no inline composer, so the mobile Add target opens Quick Add.
    await open(page, "dark", "/calendar");
    await page
      .getByRole("navigation", { name: "Mobile navigation" })
      .getByRole("button", { name: "Add task" })
      .tap();
    const dialog = page.getByRole("dialog", { name: "Quick Add", exact: true });
    await draftCorrection(page, dialog, true);
    await noPageOverflow(page);
    await capture(page, info, "quick-add-correction-mobile-dark");
  });

  for (const theme of ["light", "dark"] as const) {
    test(`Calendar Week shows a readable selected lane and its neighbor in ${theme}`, async ({
      page,
    }, info) => {
      await open(page, theme, `/projects/${projectId}/calendar`);
      const week = page.getByRole("radio", { name: "Week", exact: true });
      if (!(await week.isChecked())) {
        await week.focus();
        await page.keyboard.press("Space");
      }
      await expect(week).toBeChecked();
      const lanes = page.getByRole("region", { name: /week/i });
      await expect(lanes).toHaveAccessibleDescription(/scroll for other days/i);
      const task = lanes.getByText(WEEK_TASK, { exact: true });
      await expect(task).toBeInViewport();
      const nextDay = lanes.getByRole("button", { name: /(?:fri|friday).*21/i }).first();
      await expect(nextDay).toBeInViewport();
      await noPageOverflow(page);
      await capture(page, info, `calendar-week-mobile-${theme}`);
      const initial = await lanes.evaluate((element) => element.scrollLeft);
      await swipeLeft(page, lanes);
      await expect
        .poll(() => lanes.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(initial);
      await nextDay.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("radio", { name: "Day", exact: true })).toBeChecked();
    });
  }

  test("an empty board lane visibly peeks into the populated next lane", async ({ page }, info) => {
    await open(page, "dark", `/projects/${projectId}/board`);
    const board = page.getByRole("region", { name: `${FIXTURE_PROJECT} board`, exact: true });
    await expect(board).toHaveAccessibleDescription(/scroll for more columns/i);
    const empty = board.getByRole("region", { name: "No Section board column" });
    const next = board.getByRole("region", { name: "In progress board column" });
    await expect(empty).toBeInViewport({ ratio: 1 });
    await expect(next).toBeInViewport();
    await expect(next).not.toBeInViewport({ ratio: 0.5 });
    await noPageOverflow(page);
    await capture(page, info, "project-board-peek-mobile-dark");
    await swipeLeft(page, board);
    await expect(next.getByText(WEEK_TASK, { exact: true })).toBeInViewport();
  });
});

test.describe("320px phone and forced colors", () => {
  test.use({
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    isMobile: true,
    forcedColors: "active",
  });

  test("connection details stay reachable on a short narrow phone", async ({ page }, info) => {
    await open(page, "light", "/", { server: null });
    const disclosure = page.getByText("Running Junban yourself?", { exact: true });
    await disclosure.tap();
    const link = page.getByRole("link", { name: "Find your data folder" });
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeInViewport();
    await expect(
      page.getByText("http://127.0.0.1:4219/#access_token=TOKEN", { exact: true }),
    ).toBeVisible();
    await noPageOverflow(page);
    if (process.env.CAPTURE_PRODUCT_VISUAL === "1") {
      // Chromium paints tap highlights in a compositor layer, not in these
      // computed styles. Review this immediate touch image as well as keyboard.
      console.log(
        "Forced-colors disclosure:",
        await disclosure.evaluate((element) => {
          const css = getComputedStyle(element);
          return {
            color: css.color,
            background: css.backgroundColor,
            tapHighlight: css.getPropertyValue("-webkit-tap-highlight-color"),
          };
        }),
      );
      await page.screenshot({
        ...OPTIONS,
        path: info.outputPath("connection-expanded-mobile-forced-colors-touch.png"),
      });
    }
    await disclosure.focus();
    await page.keyboard.press("Enter");
    await expect(link).toBeHidden();
    await page.keyboard.press("Enter");
    await expect(link).toBeInViewport();
    await capture(page, info, "connection-expanded-mobile-forced-colors");
  });
});

test("the inline correction fits at a 200%-equivalent CSS viewport in Nord", async ({
  page,
}, info) => {
  // Half the desktop CSS viewport exercises layout reflow; it is not a native zoom control.
  await page.setViewportSize({ width: DESKTOP.width / 2, height: DESKTOP.height / 2 });
  await open(page, "nord", "/today");
  await draftCorrection(page, main(page));
  await noPageOverflow(page);
  await capture(page, info, "inline-today-correction-nord-reflow");
});
