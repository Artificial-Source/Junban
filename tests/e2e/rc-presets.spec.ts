import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { AppSettingsResponse, MutationResponse } from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false, newProfile: true });
});
test.afterEach(async () => {
  await server?.cleanup();
});

test("skipping inline setup keeps the capture draft and never writes workspace choices", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname === "/api/v1/settings")
      writes.push(request.url());
  });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/inbox"));
  const capture = page.getByRole("textbox", { name: "Task", exact: true });
  await capture.fill("Return library books");
  await page.getByText("Set up workspace", { exact: true }).click();
  await page.getByRole("radio", { name: "Power", exact: true }).check();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(capture).toBeFocused();
  await expect(capture).toHaveValue("Return library books");
  await page.reload();
  await expect(capture).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start with one task" })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("a new workspace starts on Standard and keeps More views closed after its first task", async ({
  page,
}) => {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/today"));
  const main = page.getByRole("main");
  const capture = main.getByRole("textbox", { name: "Task", exact: true });
  await main.getByRole("button", { name: "Water herbs every week", exact: true }).click();
  await expect(capture).toHaveValue("Water herbs every week");
  await expect(main.getByText("Repeat: Weekly")).toBeVisible();
  await capture.press("Enter");
  await expect(capture).toHaveValue("");
  await page.reload();

  const sidebar = page.getByRole("complementary", { name: "Main navigation" });
  const more = sidebar.getByRole("button", { name: "More views", exact: true });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  const views = sidebar.getByRole("navigation", { name: "Views" });
  for (const name of ["Calendar", "Stats", "Someday / Maybe", "Completed"]) {
    await expect(views.getByRole("link", { name, exact: true })).toBeVisible();
  }
  for (const name of ["Matrix", "Cancelled", "Quick Wins", "Filters & Labels"]) {
    await expect(views.getByRole("link", { name, exact: true })).toHaveCount(0);
  }
  await page.reload();
  await expect(more).toHaveAttribute("aria-expanded", "true");
});

test("a first-run preset and appearance survive reopening without enabling AI", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const externalRequests: string[] = [];
  const aiWrites: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== server.baseUrl)
      externalRequests.push(url.origin);
    if (url.pathname.startsWith("/api/v1/ai/") && request.method() !== "GET")
      aiWrites.push(url.pathname);
  });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/today"));
  await page.getByText("Set up workspace", { exact: true }).click();
  const setup = page.getByRole("form", { name: "Workspace setup" });
  await setup.getByRole("radio", { name: "Nord", exact: true }).press("Space");
  await setup.getByRole("radio", { name: "Accent color #10b981" }).press("Space");
  await setup.getByRole("radio", { name: "Standard", exact: true }).check();
  await setup.getByRole("button", { name: "Save setup" }).click();
  await expect(setup).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Task", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Start with one task" })).toHaveCount(0);
  const persisted = await page.request.get(`${server.baseUrl}/api/v1/settings`, {
    headers: { Authorization: `Bearer ${server.token}` },
  });
  expect(persisted.ok()).toBe(true);
  const settings: AppSettingsResponse = await persisted.json();
  expect(settings.appearance).toMatchObject({ theme: "nord", accent: "#10b981" });
  expect(settings.visible_views.toSorted()).toEqual(["calendar", "completed", "someday", "stats"]);
  expect(settings.workflow).toMatchObject({ chords_enabled: false, filters_enabled: false });
  expect(externalRequests).toEqual([]);
  expect(aiWrites).toEqual([]);
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/features"));
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Set up workspace", { exact: true }).click();
  await expect(dialog.getByRole("radio", { name: "Nord", exact: true })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "Accent color #10b981" })).toBeChecked();
  await dialog.getByLabel("Open AI settings when finished").check();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/ai$/);
});

test("hiding and restoring deadlines keeps the original task deadline", async ({ page }) => {
  const reply = await page.request.post(`${server.baseUrl}/api/v1/tasks`, {
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      "Idempotency-Key": randomUUID(),
    },
    data: { title: "File the permit", deadline: "2027-03-17T13:45:00Z" },
  });
  expect(reply.ok()).toBe(true);
  const receipt: MutationResponse = await reply.json();
  const snapshot = receipt.event.snapshot;
  if (snapshot?.resource_type !== "task") throw new Error("Expected the created task");
  const taskUrl = appUrlWithToken(server.baseUrl, server.token, `/tasks/${snapshot.task.id}`);
  const settingsUrl = appUrlWithToken(server.baseUrl, server.token, "/settings/features");
  await page.goto(taskUrl);
  const deadline = page.getByLabel("Deadline", { exact: true });
  await expect(deadline).toHaveValue(/T\d\d:\d\d/);
  const original = await deadline.inputValue();
  await page.goto(settingsUrl);
  const toggle = page.getByRole("checkbox", { name: "Deadlines", exact: true });
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await page.goto(taskUrl);
  await expect(page.getByRole("textbox", { name: "Task title" })).toHaveValue("File the permit");
  await expect(deadline).toHaveCount(0);
  await page.goto(settingsUrl);
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await page.goto(taskUrl);
  await expect(deadline).toHaveValue(original);
});
