import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type {
  AppSettingsResponse,
  CatalogResponse,
  CreateTaskRequest,
  TaskListResponse,
} from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

type NativeCall = { command: string; args: Record<string, unknown> };
type Shortcut = { enabled: boolean; accelerator: string };
type NativeBoundary = {
  calls: NativeCall[];
  shortcut: Shortcut;
  warn: () => void;
  finish: () => void;
};

declare global {
  interface Window {
    __desktopTest: NativeBoundary;
  }
}

const pluginWarning =
  "Plugins cannot run from this installation. Reinstall Junban in a trusted location.";
let server: ServerContext;

test.beforeEach(async () => {
  server = await startServer({ seed: false });
});

test.afterEach(async () => {
  await server?.cleanup();
});

// Simulate only the OS bridge. The production renderer, HTTP requests, and SQLite are real.
async function wireNativeBoundary(page: Page) {
  await page.addInitScript(
    ({ token, port, warning }) => {
      const callbacks = new Map<number, () => void>();
      let latestCallback = 0;
      let warningCallback = 0;
      let pluginWarning: string | null = null;
      let loginWrites = 0;
      let autostart = false;
      let publishDownload: (() => void) | undefined;
      const state: NativeBoundary = {
        calls: [],
        shortcut: { enabled: true, accelerator: "CmdOrCtrl+Shift+Space" },
        warn() {
          pluginWarning = warning;
          callbacks.get(warningCallback)?.();
        },
        finish: () => publishDownload?.(),
      };
      Object.defineProperties(window, {
        __desktopTest: { value: state },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { value: { unregisterListener() {} } },
        __TAURI_INTERNALS__: {
          value: {
            transformCallback(callback: () => void) {
              callbacks.set(++latestCallback, callback);
              return latestCallback;
            },
            async invoke(command: string, args: Record<string, unknown>) {
              const capture = location.pathname === "/capture.html";
              if (
                (!capture && location.pathname !== "/") ||
                (capture && !["desktop_bootstrap", "desktop_hide_capture"].includes(command))
              ) {
                throw new Error(`Unexpected ${command} in ${location.pathname}`);
              }
              state.calls.push({ command, args });
              switch (command) {
                case "desktop_bootstrap":
                  return token;
                case "desktop_status":
                  return {
                    database_path: "/app-data/Junban/junban.db",
                    port,
                    autostart,
                    shortcut_available: true,
                    shortcut_reason: null,
                    plugin_warning: pluginWarning,
                    update_configured: true,
                  };
                case "desktop_set_autostart":
                  if (++loginWrites > 1) autostart = Boolean(args.enabled);
                  return autostart;
                case "desktop_set_shortcut":
                  if (args.accelerator === "Ctrl+Alt+Q") throw "This shortcut is already in use.";
                  state.shortcut = {
                    enabled: Boolean(args.enabled),
                    accelerator: String(args.accelerator),
                  };
                  return state.shortcut;
                case "desktop_check_update":
                  return { version: "0.2.0", notes: "Improved calendar navigation." };
                case "desktop_bind_download":
                  return false;
                case "desktop_finish_download":
                  await new Promise<void>((resolve) => {
                    publishDownload = resolve;
                  });
                  return "junban (1).junban-backup";
                case "plugin:event|listen":
                  warningCallback = Number(args.handler);
                  return 1;
                case "plugin:event|unlisten":
                case "desktop_prepare_download":
                case "desktop_hide_capture":
                case "desktop_copy_token":
                case "desktop_rotate_token":
                case "desktop_restart":
                case "desktop_install_update":
                  return null;
                default:
                  throw new Error(`Unexpected desktop command: ${command}`);
              }
            },
          },
        },
      });
    },
    { token: server.token, port: Number(new URL(server.baseUrl).port), warning: pluginWarning },
  );
}

async function commands(page: Page, name: string) {
  return page.evaluate((command) => {
    const boundary = window.__desktopTest;
    return boundary.calls.filter((call) => call.command === command).map((call) => call.args);
  }, name);
}

const auth = () => ({ Authorization: `Bearer ${server.token}` });

test("capture before main replays lost tag and task receipts exactly once and keeps its draft and focus", async ({
  page,
  request,
  browser,
}) => {
  const initial = await request.get(`${server.baseUrl}/api/v1/settings`, { headers: auth() });
  await expect(initial).toBeOK();
  const settings: AppSettingsResponse = await initial.json();
  async function setTheme(theme: "dark" | "light") {
    const result = await request.patch(`${server.baseUrl}/api/v1/settings`, {
      headers: { ...auth(), "Idempotency-Key": crypto.randomUUID() },
      data: { appearance: { ...settings.appearance, theme } },
    });
    await expect(result).toBeOK();
  }
  await setTheme("dark");
  const project = await request.post(`${server.baseUrl}/api/v1/projects`, {
    headers: { ...auth(), "Idempotency-Key": crypto.randomUUID() },
    data: { name: "Events", color: "#6366f1", view: "list" },
  });
  await expect(project).toBeOK();
  await page.setViewportSize({ width: 680, height: 140 });
  await wireNativeBoundary(page);
  let parseCount = 0;
  let firstDueDate: string | null = null;
  const tagAttempts: { operation: string; body: string }[] = [];
  const taskAttempts: { operation: string; body: string }[] = [];
  await page.route("**/api/v1/parse/quick-entry", async (route) => {
    parseCount++;
    const response = await route.fetch();
    const parsed = await response.json();
    firstDueDate ??= parsed.due_date;
    await route.fulfill({
      response,
      json: parseCount === 1 ? parsed : { ...parsed, due_date: "2040-01-01" },
    });
  });
  for (const [path, attempts] of [
    ["tags", tagAttempts],
    ["tasks", taskAttempts],
  ] as const) {
    await page.route(`**/api/v1/${path}`, async (route) => {
      const req = route.request();
      if (req.method() !== "POST") return route.continue();
      attempts.push({ operation: req.headers()["idempotency-key"], body: req.postData() ?? "" });
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (attempts.length < 3) await route.abort("failed");
      else await route.fulfill({ response });
    });
  }
  const dependencies: string[] = [];
  page.on("request", (req) => dependencies.push(new URL(req.url()).pathname));

  await page.goto(`${server.baseUrl}/capture.html`);
  const input = page.getByRole("textbox", { name: "Task" });
  await expect(input).toBeFocused();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(page.getByRole("heading", { name: "Quick Capture" })).toBeVisible();
  expect(page.context().pages()).toEqual([page]);
  expect(dependencies.some((path) => /\/(?:main|AIChatRoute|PluginsTab)-/.test(path))).toBe(false);

  const draft = "Bring lunch tomorrow @Events #Fieldwork";
  await input.fill(draft);
  await input.press("Enter");
  await expect(page.getByText("Save not confirmed. Retry to finish this task.")).toBeVisible();
  await expect(input).toHaveValue(draft);
  await expect(input).not.toBeEditable();
  await input.press("Escape");
  await expect.poll(() => commands(page, "desktop_hide_capture")).toHaveLength(1);
  await setTheme("light");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(input).toBeFocused();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await expect(input).toHaveValue(draft);
  await input.press("Enter");
  await expect.poll(() => taskAttempts.length).toBe(2);
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
  await expect(input).toHaveValue(draft);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(input).toHaveValue("");
  await expect.poll(() => commands(page, "desktop_hide_capture")).toHaveLength(2);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(() => commands(page, "desktop_hide_capture")).toHaveLength(3);

  expect(parseCount).toBe(1);
  expect(firstDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(tagAttempts).toEqual(Array(3).fill(tagAttempts[0]));
  expect(taskAttempts).toEqual(Array(3).fill(taskAttempts[0]));
  expect(tagAttempts[0].operation).not.toEqual(taskAttempts[0].operation);
  const catalog = (await (
    await request.get(`${server.baseUrl}/api/v1/catalog`, { headers: auth() })
  ).json()) as CatalogResponse;
  const tags = catalog.tags.filter(({ name }) => name.toLowerCase() === "fieldwork");
  expect(tags).toHaveLength(1);
  const projectId = catalog.projects.find(({ name }) => name === "Events")?.id;
  expect(projectId).toBeTruthy();
  const body = JSON.parse(taskAttempts[0].body) as CreateTaskRequest;
  expect(body).toMatchObject({
    due_date: firstDueDate,
    project_id: projectId,
    tag_ids: [tags[0].id],
  });
  const list = (await (
    await request.get(`${server.baseUrl}/api/v1/tasks`, { headers: auth() })
  ).json()) as TaskListResponse;
  expect(list.tasks).toHaveLength(1);
  expect(list.tasks[0]).toMatchObject({ title: "Bring lunch", tag_ids: [tags[0].id] });
  expect(await page.evaluate(() => sessionStorage.getItem("junban-access-token"))).toBeNull();

  const hosted = await browser.newPage();
  try {
    await hosted.goto(appUrlWithToken(server.baseUrl, server.token, "/upcoming"));
    await expect(hosted.getByText("Bring lunch", { exact: true })).toBeVisible();
  } finally {
    await hosted.close();
  }
});

test("desktop settings use OS readback, preserve rejected drafts and bindings, and retain the install warning", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await wireNativeBoundary(page);
  await page.route("**/api/v1/hosts", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({
        status: 409,
        json: {
          request_id: "test",
          error: {
            code: "conflict",
            message: "Hosting requires the preferred port, which is busy.",
            retryable: false,
          },
        },
      });
    } else {
      await route.fulfill({
        json: {
          enabled: false,
          hosts: ["127.0.0.1"],
          cli_hosts: ["127.0.0.1"],
          custom_hosts: ["kept.example.ts.net"],
        },
      });
    }
  });
  await page.route("**/api/v1/settings", async (route) => {
    const response = await route.fetch();
    const shortcut = await page.evaluate(() => window.__desktopTest.shortcut);
    await route.fulfill({
      response,
      json: { ...(await response.json()), capture_shortcut: shortcut },
    });
  });
  await page.goto(`${server.baseUrl}/#/settings/hosted`);
  await expect(page.getByText("Local server running")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Tailscale command" })).toHaveValue(
    `tailscale serve --bg ${server.baseUrl}`,
  );
  const content = page.getByTestId("settings-content");
  await expect(page.getByText("Effective hosts · Hosting off")).toBeVisible();
  const launch = page.getByRole("checkbox", { name: "Launch at login" });
  await expect(launch).not.toBeChecked();
  await launch.press("Space");
  await expect(content.getByRole("alert")).toContainText("operating system did not change");
  await expect(launch).not.toBeChecked();
  await launch.press("Space");
  await expect(launch).toBeChecked();
  await page.getByRole("checkbox", { name: "Hosted web access" }).press("Space");
  const hostInput = page.getByLabel("Tailnet or MagicDNS hostnames");
  await hostInput.fill("new.example.ts.net");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(content.getByRole("alert")).toContainText("preferred port");
  await expect(hostInput).toHaveValue("new.example.ts.net");
  await expect(page.getByText("Effective hosts · Hosting off")).toBeVisible();

  await page.getByRole("button", { name: "Copy token" }).click();
  await expect.poll(() => commands(page, "desktop_copy_token")).toHaveLength(1);
  await page.getByRole("button", { name: "Rotate token" }).click();
  await expect.poll(() => commands(page, "desktop_rotate_token")).toHaveLength(0);
  await page.getByRole("alertdialog").getByRole("button", { name: "Rotate token" }).click();
  await expect.poll(() => commands(page, "desktop_rotate_token")).toHaveLength(1);
  await expect(page.getByLabel("New access token")).toHaveCount(0);

  await page.getByRole("button", { name: "Keyboard", exact: true }).click();
  await expect(page).toHaveURL(`${server.baseUrl}/#/settings/keyboard`);
  const record = page.getByRole("button", { name: "Record shortcut" });
  await record.click();
  await page.keyboard.press("Escape");
  await expect(record).toBeFocused();
  await expect.poll(() => commands(page, "desktop_set_shortcut")).toHaveLength(0);
  await record.click();
  await page.keyboard.press("Control+Alt+k");
  await expect(page.getByText("Ctrl+Alt+K", { exact: true })).toBeVisible();
  await record.click();
  await page.keyboard.press("Control+Alt+q");
  await expect(page.getByText("This shortcut is already in use.")).toBeVisible();
  await expect(page.getByText("Ctrl+Alt+K", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reset shortcut" }).click();
  await expect(page.getByText("CmdOrCtrl+Shift+Space", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Extensions" }).click();
  await page.evaluate(() => window.__desktopTest.warn());
  await expect(content.getByText(pluginWarning)).toBeVisible();
  await page.getByRole("button", { name: "About", exact: true }).click();
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByText("Improved calendar navigation.")).toBeVisible();
  await page.getByRole("button", { name: "Install update…" }).click();
  await expect.poll(() => commands(page, "desktop_install_update")).toHaveLength(0);
  await page.getByRole("alertdialog").getByRole("button", { name: "Install and restart" }).click();
  await expect.poll(() => commands(page, "desktop_install_update")).toHaveLength(1);
});

test("complete backup bytes are downloaded, picked, restored and reopened via the visible restart", async ({
  page,
  request,
}) => {
  await wireNativeBoundary(page);
  const tasksUrl = `${server.baseUrl}/api/v1/tasks`;
  async function add(title: string) {
    const response = await request.post(tasksUrl, {
      data: { title },
      headers: { ...auth(), "Idempotency-Key": crypto.randomUUID() },
    });
    expect(response.ok()).toBe(true);
  }
  await add("Original backup task");
  await page.goto(`${server.baseUrl}/#/settings/data`);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Create backup" }).click();
  const download = await downloadPromise;
  const bytes = await readFile(await download.path());
  expect(bytes.length).toBeGreaterThan(0);
  await expect(page.getByText("Saved junban (1).junban-backup to Downloads.")).toHaveCount(0);
  const requests = await commands(page, "desktop_bind_download");
  expect(requests[0]).toMatchObject({
    filename: "junban.junban-backup",
    url: expect.stringMatching(/^blob:http:\/\/127\.0\.0\.1:/),
  });
  await page.evaluate(() => window.__desktopTest.finish());
  await expect(page.getByText("Saved junban (1).junban-backup to Downloads.")).toBeVisible();
  await add("Task created after backup");
  const fileChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Restore backup…" }).click();
  await (
    await fileChooser
  ).setFiles({
    name: "complete.junban-backup",
    mimeType: "application/octet-stream",
    buffer: bytes,
  });
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("complete.junban-backup");
  await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
  const restart = page.getByRole("button", { name: "Restart Junban", exact: true });
  await expect(restart).toBeVisible();
  await expect.poll(() => commands(page, "desktop_restart")).toHaveLength(0);
  await restart.click();
  await expect.poll(() => commands(page, "desktop_restart")).toHaveLength(1);
  // A real native package performs this process handoff; here the HTTP owner is the fixture.
  await server.restart();
  await page.goto(`${server.baseUrl}/#/inbox`);
  await page.reload();
  await expect(page.getByText("Original backup task", { exact: true })).toBeVisible();
  await expect(page.getByText("Task created after backup", { exact: true })).toHaveCount(0);
});

test("hosted browser keeps fragment authentication and never offers native controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${server.baseUrl}/capture.html`);
  await expect(page.getByText("Quick Capture is available in Junban desktop.")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings"));
  await page.getByRole("button", { name: "Hosted", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Allowed hosts" })).toBeVisible();
  await expect(page.getByLabel("Launch at login")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy token" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to settings" }).click();
  await expect(page.getByRole("button", { name: "About" })).toHaveCount(0);
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
  await expect(page.getByLabel("Desktop notifications")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("junban-access-token") !== null)).toBe(
    true,
  );
});
