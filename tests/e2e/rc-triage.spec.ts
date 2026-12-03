import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => {
  await server?.cleanup();
});

async function create(resource: string, data: Record<string, unknown>) {
  const response = await fetch(`${server.baseUrl}/api/v1/${resource}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify(data),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return (await response.json()).event.primary.id as string;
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
  const copy = page.getByRole("button", { name: "Press the seams (copy)", exact: true });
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
    await expect(main.getByRole("heading", { name: "Inbox" })).toBeVisible();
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
  await expect(dialog.getByRole("tab", { name: "Activity" })).toHaveCount(0);
  await expect(dialog.getByLabel("Estimated minutes")).toHaveCount(0);
});
