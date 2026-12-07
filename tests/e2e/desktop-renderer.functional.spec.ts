import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import type {
  AppSettingsResponse,
  CatalogResponse,
  CreateTaskRequest,
  TaskListResponse,
  TemporalSettingsResponse,
} from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

type NativeCall = { command: string; args: Record<string, unknown> };
type Shortcut = { enabled: boolean; accelerator: string };
type NativeBoundary = {
  calls: NativeCall[];
  shortcut: Shortcut;
  warn: () => void;
  finish: () => void;
  setWindowState: (maximized: boolean) => void;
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
async function wireNativeBoundary(
  page: Page,
  options: {
    platform?: "linux" | "windows" | "macos";
    autostartError?: string;
    autostartBlocked?: boolean;
    shortcutAvailable?: boolean;
    shortcutReason?: string;
    recoveredDraft?: string;
  } = {},
) {
  await page.addInitScript(
    ({ token, port, warning, options }) => {
      const callbacks = new Map<number, (event: { payload?: unknown }) => void>();
      const listeners = new Map<string, number>();
      const emit = (event: string, payload?: unknown) => {
        callbacks.get(listeners.get(event) ?? 0)?.({ payload });
      };
      let latestCallback = 0;
      let pluginWarning: string | null = null;
      let loginWrites = 0;
      let autostart = false;
      let maximized = false;
      let shortcutReason = options.shortcutReason ?? null;
      let recoveredDraft = options.recoveredDraft ?? null;
      let publishDownload: (() => void) | undefined;
      const state: NativeBoundary = {
        calls: [],
        shortcut: { enabled: true, accelerator: "CmdOrCtrl+Shift+Space" },
        warn() {
          pluginWarning = warning;
          emit("desktop:plugin-warning");
        },
        finish: () => publishDownload?.(),
        setWindowState(next) {
          maximized = next;
          emit("desktop:window-state", maximized);
        },
      };
      Object.defineProperties(window, {
        __JUNBAN_CAPTURE_PRESENTATION__: { value: 1, writable: true },
        __desktopTest: { value: state },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { value: { unregisterListener() {} } },
        __TAURI_INTERNALS__: {
          value: {
            transformCallback(callback: (event: { payload?: unknown }) => void) {
              callbacks.set(++latestCallback, callback);
              return latestCallback;
            },
            async invoke(command: string, args: Record<string, unknown>) {
              const capture = location.pathname === "/capture.html";
              const captureCommands = [
                "desktop_hide_capture",
                "desktop_recovered_capture_draft",
                "desktop_clear_recovered_capture_draft",
              ];
              if (
                capture
                  ? command !== "desktop_bootstrap" && !captureCommands.includes(command)
                  : location.pathname !== "/" || captureCommands.includes(command)
              ) {
                throw new Error(`Unexpected ${command} in ${location.pathname}`);
              }
              state.calls.push({ command, args });
              switch (command) {
                case "desktop_bootstrap":
                  return token;
                case "desktop_recovered_capture_draft":
                  return recoveredDraft;
                case "desktop_clear_recovered_capture_draft":
                  recoveredDraft = null;
                  return;
                case "desktop_status":
                  return {
                    database_path: "/app-data/Junban/junban.db",
                    port,
                    platform: options.platform ?? "linux",
                    autostart:
                      options.autostartError && !options.autostartBlocked ? null : autostart,
                    autostart_error: options.autostartError ?? null,
                    shortcut_available: options.shortcutAvailable ?? true,
                    shortcut_registered: state.shortcut.enabled && !shortcutReason,
                    shortcut_reason: shortcutReason,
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
                  shortcutReason = null;
                  return state.shortcut;
                case "desktop_window_action":
                  if (args.action === "toggleMaximize") state.setWindowState(!maximized);
                  return maximized;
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
                  listeners.set(String(args.event), Number(args.handler));
                  return args.handler;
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
    {
      token: server.token,
      port: Number(new URL(server.baseUrl).port),
      warning: pluginWarning,
      options,
    },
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
      if (attempts.length === 1) await route.abort("failed");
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

  const draft = "Bring lunch tomorrow at 3pm +Events #Fieldwork every 2 weeks";
  await input.fill(draft);
  expect(await page.evaluate(() => window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.(1))).toBe(false);
  await input.press("Enter");
  await expect(page.getByText("Save not confirmed. Retry to finish this task.")).toBeVisible();
  await expect(input).toHaveValue(draft);
  await expect(input).not.toBeEditable();
  expect(tagAttempts).toHaveLength(1);
  expect(taskAttempts).toHaveLength(0);
  await input.press("Escape");
  await expect
    .poll(() => commands(page, "desktop_hide_capture"))
    .toEqual([{ presentation: 1, confirmed: false }]);
  expect(await page.evaluate(() => window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.(1))).toBe(false);
  await setTheme("light");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(input).toBeFocused();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await expect(input).toHaveValue(draft);
  expect(tagAttempts).toHaveLength(1);
  expect(taskAttempts).toHaveLength(0);
  await input.press("Enter");
  await expect.poll(() => taskAttempts.length).toBe(1);
  await expect(page.getByText("Save not confirmed. Retry to finish this task.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
  await expect(input).toHaveValue(draft);
  expect(tagAttempts).toEqual([tagAttempts[0], tagAttempts[0]]);
  expect(taskAttempts).toHaveLength(1);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(input).toHaveValue("");
  await expect
    .poll(() => commands(page, "desktop_hide_capture"))
    .toEqual([
      { presentation: 1, confirmed: false },
      { presentation: 1, confirmed: true },
    ]);
  await expect
    .poll(() => page.evaluate(() => window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.(1)))
    .toBe(true);
  await expect(input).not.toBeEditable();
  await page.evaluate(() => {
    window.__JUNBAN_CAPTURE_PRESENTATION__ = 2;
    window.dispatchEvent(new Event("focus"));
  });
  await expect(input).toBeEditable();
  expect(await page.evaluate(() => window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.(1))).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(() => commands(page, "desktop_hide_capture")).toHaveLength(3);
  const close = page.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeVisible();
  await close.focus();
  await close.press("Enter");
  await expect.poll(() => commands(page, "desktop_hide_capture")).toHaveLength(4);

  expect(parseCount).toBe(1);
  expect(firstDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(tagAttempts).toEqual([tagAttempts[0], tagAttempts[0]]);
  expect(taskAttempts).toEqual([taskAttempts[0], taskAttempts[0]]);
  expect(tagAttempts[0].operation).not.toEqual(taskAttempts[0].operation);
  const catalog = (await (
    await request.get(`${server.baseUrl}/api/v1/catalog`, { headers: auth() })
  ).json()) as CatalogResponse;
  const tags = catalog.tags.filter(({ name }) => name.toLowerCase() === "fieldwork");
  expect(tags).toHaveLength(1);
  const projectId = catalog.projects.find(({ name }) => name === "Events")?.id;
  expect(projectId).toBeTruthy();
  const temporal = await request.get(`${server.baseUrl}/api/v1/settings/temporal`, {
    headers: auth(),
  });
  await expect(temporal).toBeOK();
  const { time_zone }: TemporalSettingsResponse = await temporal.json();
  const body = JSON.parse(taskAttempts[0].body) as CreateTaskRequest;
  expect(body).toMatchObject({
    due_date: firstDueDate,
    due_time: { time: "15:00:00", time_zone },
    recurrence_rule: "every 2 weeks",
    project_id: projectId,
    tag_ids: [tags[0].id],
  });
  const list = (await (
    await request.get(`${server.baseUrl}/api/v1/tasks`, { headers: auth() })
  ).json()) as TaskListResponse;
  expect(list.tasks).toHaveLength(1);
  expect(list.tasks[0]).toMatchObject({
    title: "Bring lunch",
    due_date: firstDueDate,
    due_time: { time: "15:00:00", time_zone },
    recurrence_rule: "every 2 weeks",
    project_id: projectId,
    tag_ids: [tags[0].id],
  });
  expect(await page.evaluate(() => sessionStorage.getItem("junban-access-token"))).toBeNull();

  const hosted = await browser.newPage();
  try {
    await hosted.goto(appUrlWithToken(server.baseUrl, server.token, "/upcoming"));
    await expect(hosted.getByText("Bring lunch", { exact: true })).toBeVisible();
  } finally {
    await hosted.close();
  }
});

test("a delayed save receipt cannot dismiss a newly reopened capture", async ({ page }) => {
  await wireNativeBoundary(page);
  const committed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/v1/tasks", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    committed.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await page.goto(`${server.baseUrl}/capture.html`);
  const input = page.getByRole("textbox", { name: "Task" });
  await input.fill("Save before shortcut");
  await input.press("Enter");
  await committed.promise;
  try {
    expect(await page.evaluate(() => window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.(1))).toBe(false);
    await page.evaluate(() => {
      window.__JUNBAN_CAPTURE_PRESENTATION__ = 2;
      window.dispatchEvent(new Event("focus"));
    });
  } finally {
    release.resolve();
  }
  await expect(input).toBeEditable();
  await input.fill("Keep this next draft");
  expect(await commands(page, "desktop_hide_capture")).toEqual([]);
  expect(await page.evaluate(() => window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.(2))).toBe(false);
  await expect(input).toHaveValue("Keep this next draft");
});

test("recovered capture text is not replayed and is cleared only after the user submits", async ({
  page,
  request,
}) => {
  const title = "Capture draft from before restore";
  await wireNativeBoundary(page, { recoveredDraft: title });
  const taskWrites: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/v1/tasks") {
      taskWrites.push(req.headers()["idempotency-key"]);
    }
  });
  await page.goto(`${server.baseUrl}/capture.html`);
  const draft = page.getByRole("textbox", { name: "Task" });
  await expect(draft).toHaveValue(title);
  await expect(draft).toBeFocused();
  await expect(
    page.getByText("Draft recovered after restart. Review it before adding."),
  ).toBeVisible();
  await draft.press("Escape");
  await expect.poll(() => commands(page, "desktop_hide_capture")).toHaveLength(1);
  expect(await page.evaluate(() => window.__JUNBAN_CLAIM_EMPTY_CAPTURE__?.(1))).toBe(false);
  expect(taskWrites).toHaveLength(0);
  expect(await commands(page, "desktop_clear_recovered_capture_draft")).toHaveLength(0);
  await expect(draft).toHaveValue(title);
  await draft.press("Enter");
  await expect(draft).toHaveValue("");
  await expect.poll(() => commands(page, "desktop_clear_recovered_capture_draft")).toHaveLength(1);
  expect(taskWrites).toHaveLength(1);
  expect(taskWrites[0]).toBeTruthy();
  const response = await request.get(`${server.baseUrl}/api/v1/tasks`, { headers: auth() });
  await expect(response).toBeOK();
  const { tasks } = (await response.json()) as TaskListResponse;
  expect(tasks.map((task) => task.title)).toEqual([title]);
});

test("desktop settings use OS readback, preserve rejected drafts and bindings, and retain the install warning", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await wireNativeBoundary(page);
  const edits: { enabled?: boolean; hosts: string[] }[] = [];
  await page.route("**/api/v1/hosts", async (route) => {
    if (route.request().method() === "PUT") {
      const edit = route.request().postDataJSON() as (typeof edits)[number];
      edits.push(edit);
      await route.fulfill({
        status: 409,
        json: {
          request_id: "test",
          error: {
            code: "conflict",
            message: edit.enabled
              ? "Hosting requires the preferred port, which is busy."
              : "The custom hostname was rejected.",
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
  const enableHosting = page.getByRole("checkbox", { name: "Hosted web access" });
  const hostInput = page.getByLabel("Tailnet or MagicDNS hostnames");
  await hostInput.fill("new.example.ts.net");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(content.getByRole("alert")).toContainText("custom hostname was rejected");
  await expect(hostInput).toHaveValue("new.example.ts.net");
  await expect(page.getByText("Effective hosts · Hosting off")).toBeVisible();
  await enableHosting.press("Space");
  await expect(content.getByRole("alert")).toContainText("preferred port");
  await expect(enableHosting).not.toBeChecked();
  await expect(hostInput).toHaveValue("new.example.ts.net");
  expect(edits).toEqual([
    { hosts: ["new.example.ts.net"] },
    { enabled: true, hosts: ["kept.example.ts.net"] },
  ]);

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
  await expect(page.getByText("Saved to Downloads: junban (1).junban-backup")).toHaveCount(0);
  const requests = await commands(page, "desktop_bind_download");
  expect(requests[0]).toMatchObject({
    filename: "junban.junban-backup",
    url: expect.stringMatching(/^blob:http:\/\/127\.0\.0\.1:/),
  });
  await page.evaluate(() => window.__desktopTest.finish());
  await expect(page.getByText("Saved to Downloads: junban (1).junban-backup")).toBeVisible();
  await add("Task created after backup");
  const fileChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Restore a backup…" }).click();
  await (
    await fileChooser
  ).setFiles({
    name: "complete.junban-backup",
    mimeType: "application/octet-stream",
    buffer: bytes,
  });
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("complete.junban-backup");
  await dialog.getByRole("button", { name: "Replace tasks and settings", exact: true }).click();
  const restart = page.getByRole("button", { name: "Restart Junban", exact: true });
  await expect(restart).toBeVisible();
  await expect(page.getByRole("main")).toContainText("Restore complete.");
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

test("a lost restore reply requires a restart without announcing success", async ({
  page,
  request,
}) => {
  await wireNativeBoundary(page);
  const backup = await request.get(`${server.baseUrl}/api/v1/backup`, { headers: auth() });
  expect(backup.ok()).toBe(true);
  await page.route("**/api/v1/backup/restore", async (route) => {
    // Let the disposable owner commit the restore, then lose only the reply.
    const restored = await route.fetch();
    expect(restored.ok()).toBe(true);
    await route.abort("connectionreset");
  });
  await page.goto(`${server.baseUrl}/#/settings/data`);
  const fileChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Restore a backup…" }).click();
  await (
    await fileChooser
  ).setFiles({
    name: "original.junban-backup",
    mimeType: "application/octet-stream",
    buffer: await backup.body(),
  });
  await page.getByRole("button", { name: "Replace tasks and settings", exact: true }).click();
  const gate = page.getByRole("main");
  await expect(gate.getByRole("button", { name: "Restart Junban", exact: true })).toBeVisible();
  await expect(gate).toContainText(/couldn.t confirm/i);
  await expect(gate).not.toContainText(/backup was restored|restore complete/i);
  expect(await commands(page, "desktop_restart")).toHaveLength(0);
});

test("the desktop titlebar follows the theme and reads window state from named native controls", async ({
  page,
  request,
}, testInfo) => {
  await page.setViewportSize({ width: 1050, height: 700 });
  await wireNativeBoundary(page);
  const settingsUrl = `${server.baseUrl}/api/v1/settings`;
  const before = await request.get(settingsUrl, { headers: auth() });
  const task = await request.post(`${server.baseUrl}/api/v1/tasks`, {
    headers: { ...auth(), "Idempotency-Key": crypto.randomUUID() },
    data: { title: "Focus mode fixture" },
  });
  await expect(task).toBeOK();
  await expect(before).toBeOK();
  const settings: AppSettingsResponse = await before.json();
  const bar = page.getByRole("banner", { name: "Junban window controls" });
  const maximize = bar.getByRole("button", { name: "Maximize window" });
  const restore = bar.getByRole("button", { name: "Restore window" });
  const colors: string[] = [];
  for (const theme of ["light", "dark"] as const) {
    const response = await request.patch(settingsUrl, {
      headers: { ...auth(), "Idempotency-Key": crypto.randomUUID() },
      data: {
        appearance: { ...settings.appearance, theme },
        features: { ...settings.features, focus_mode_enabled: true },
      },
    });
    await expect(response).toBeOK();
    await page.goto(`${server.baseUrl}/#/inbox`);
    await page.reload();
    await expect(bar).toHaveCount(1);
    await expect(maximize).toBeVisible();
    await expect(page.getByText("Focus mode fixture", { exact: true })).toBeVisible();
    if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    const workspace = page.getByRole("main");
    const titlebox = await bar.boundingBox();
    const workbox = await workspace.boundingBox();
    expect(titlebox).toBeTruthy();
    expect(workbox!.y).toBeGreaterThanOrEqual(titlebox!.y + titlebox!.height);
    colors.push(await bar.evaluate((element) => getComputedStyle(element).backgroundColor));
    await expect(bar.locator("img")).toHaveCount(0);
    await expect(bar.getByText("Junban", { exact: true })).toHaveCount(0);
    await expect(bar.getByRole("button")).toHaveCount(3);
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toHaveCount(1);
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await page.keyboard.press("Tab");
    const minimize = bar.getByRole("button", { name: "Minimize window" });
    await expect(minimize).toBeFocused();
    await expect(minimize).toHaveCSS("outline-width", "2px");
    const result = await new AxeBuilder({ page })
      .include('header[aria-label="Junban window controls"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(result.violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`${theme}-workspace.png`) });
    await skip.press("Enter");
    await expect(workspace).toBeFocused();
    await expect(page).toHaveURL(`${server.baseUrl}/#/inbox`);
  }
  expect(new Set(colors).size).toBe(2);
  await page.goto(`${server.baseUrl}/#/inbox?focus=1`);
  const focusMode = page.getByRole("dialog", { name: "Focus mode" });
  const exitFocus = focusMode.getByRole("button", { name: "Exit focus mode" });
  await expect(exitFocus).toBeVisible();
  await exitFocus.focus();
  await expect(exitFocus).toBeFocused();
  const [titlebarBounds, focusBounds] = await Promise.all([
    bar.boundingBox(),
    focusMode.boundingBox(),
  ]);
  expect(focusBounds!.y).toBeGreaterThanOrEqual(titlebarBounds!.y + titlebarBounds!.height);
  await exitFocus.click();
  await expect(focusMode).toBeHidden();
  await bar.getByRole("button", { name: "Minimize window" }).press("Enter");
  await maximize.press("Space");
  await expect(restore).toBeVisible();
  await page.evaluate(() => window.__desktopTest.setWindowState(false));
  await expect(maximize).toBeVisible();
  const titleSurface = bar.locator("[data-desktop-drag-handle]");
  const windowActions = async () =>
    (await commands(page, "desktop_window_action")).map((args) => args.action);
  await titleSurface.dblclick();
  await expect(restore).toBeVisible();
  await restore.press("Enter");
  await expect(maximize).toBeVisible();
  await titleSurface.click({ position: { x: 24, y: 16 } });
  const { x, y } = (await titleSurface.boundingBox())!;
  await page.mouse.move(x + 88, y + 16);
  await page.mouse.down();
  await page.mouse.move(x + 90, y + 16);
  expect(await windowActions()).not.toContain("drag");
  await page.mouse.move(x + 106, y + 16);
  await expect.poll(windowActions).toContain("drag");
  await page.mouse.move(x + 120, y + 16);
  await page.mouse.up();
  await bar.getByRole("button", { name: "Close window" }).press("Enter");
  await expect.poll(windowActions).toContain("close");
  const actions = await windowActions();
  expect(actions).toContain("state");
  expect(actions.filter((action) => action !== "state")).toEqual([
    "minimize",
    "toggleMaximize",
    "toggleMaximize",
    "toggleMaximize",
    "drag",
    "close",
  ]);
});

test("short desktop windows keep all three planning dialogs below the titlebar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 300 });
  await wireNativeBoundary(page);
  await page.goto(`${server.baseUrl}/#/today`);
  const bar = page.getByRole("banner", { name: "Junban window controls" });
  await expect(bar).toBeVisible();
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  const title = (await bar.boundingBox())!;
  const bottom = title.y + title.height;
  for (const shortcut of ["p", "e", "w"]) {
    await page.keyboard.press("g");
    await page.keyboard.press(shortcut);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const [backdrop, bounds] = await Promise.all([
      dialog.locator("..").boundingBox(),
      dialog.boundingBox(),
    ]);
    expect(backdrop!.y).toBeGreaterThanOrEqual(bottom);
    expect(bounds!.y).toBeGreaterThanOrEqual(bottom);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("Windows startup policy reports disabled login with OS remediation", async ({ page }) => {
  const reason =
    "Windows disabled Junban at login. To re-enable it, open Settings > Apps > Startup.";
  await wireNativeBoundary(page, {
    platform: "windows",
    autostartError: reason,
    autostartBlocked: true,
  });
  await page.goto(`${server.baseUrl}/#/settings/hosted`);
  const launch = page.getByRole("checkbox", { name: "Launch at login" });
  await expect(launch).not.toBeChecked();
  await expect(launch).toBeDisabled();
  await expect(page.getByRole("region", { name: "Startup" })).toContainText(reason);
  await expect(page.getByRole("button", { name: "Copy token" })).toBeEnabled();
});

test("macOS leaves room for native traffic lights and login read failure does not gate other controls", async ({
  page,
}) => {
  await wireNativeBoundary(page, {
    platform: "macos",
    autostartError: "A conflicting login item already exists.",
    shortcutReason: "Quick Capture shortcut already belongs to another app.",
  });
  await page.goto(`${server.baseUrl}/#/settings/hosted`);
  const bar = page.getByRole("banner", { name: "Junban window controls" });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button")).toHaveCount(0);
  await expect(bar.locator("[data-desktop-drag-handle]")).toHaveCSS("margin-left", "80px");
  await expect(page.getByRole("region", { name: "Startup" })).toContainText(
    "A conflicting login item already exists.",
  );
  await expect(page.getByText("Local server running")).toBeVisible();
  await page.getByRole("button", { name: "Copy token" }).click();
  await expect.poll(() => commands(page, "desktop_copy_token")).toHaveLength(1);
  await page.evaluate(() => window.__desktopTest.warn());
  await page.getByRole("button", { name: "Extensions" }).click();
  await expect(page.getByText(pluginWarning).first()).toBeVisible();
  await page.getByRole("button", { name: "Keyboard", exact: true }).click();
  await expect(page.getByText("Cmd+Q", { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Quick Capture shortcut already belongs to another app." }),
  ).toBeVisible();
  const shortcut = page.getByRole("checkbox", { name: "Enable global shortcut" });
  await expect(shortcut).not.toBeChecked();
  const record = page.getByRole("button", { name: "Record shortcut" });
  await expect(record).toBeEnabled();
  await record.click();
  await page.keyboard.press("Control+Alt+k");
  await expect(shortcut).toBeChecked();
  await expect(
    page.getByText("Quick Capture shortcut already belongs to another app."),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "About", exact: true }).click();
  await expect(page.getByRole("button", { name: "Check for updates" })).toBeEnabled();
});

test("an unavailable desktop shortcut offers a launcher fallback with no write controls", async ({
  page,
}) => {
  await wireNativeBoundary(page, {
    shortcutAvailable: false,
    shortcutReason: "Global shortcuts are not supported on this Wayland session.",
  });
  await page.goto(`${server.baseUrl}/#/settings/keyboard`);
  await expect(
    page.getByText("Global shortcuts are not supported", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("junban-desktop --quick-capture")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Enable global shortcut" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Record shortcut" })).toBeDisabled();
  expect(await commands(page, "desktop_set_shortcut")).toHaveLength(0);
  const quitHelp = page.getByText("Quit Junban", { exact: true }).locator("..");
  await expect(quitHelp.getByText("Ctrl+Q", { exact: true })).toBeVisible();
  await expect(quitHelp.getByRole("button")).toHaveCount(0);
});

test("the hosted browser retains host edits until an operator explicitly enables access", async ({
  page,
}) => {
  let enabled = false;
  let hosts = ["kept.example.ts.net", "removed.example.ts.net"];
  const writes: { enabled?: boolean; hosts: string[] }[] = [];
  await page.route("**/api/v1/hosts", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as (typeof writes)[number];
      writes.push(body);
      if (body.hosts.includes("rejected.example.ts.net")) {
        await route.fulfill({
          status: 409,
          json: {
            request_id: "host-policy-conflict",
            error: {
              code: "conflict",
              message: "This hostname is not available.",
              retryable: false,
            },
          },
        });
        return;
      }
      if (body.enabled !== undefined) enabled = body.enabled;
      hosts = body.hosts;
    }
    await route.fulfill({
      json: {
        enabled,
        custom_hosts: hosts,
        cli_hosts: ["127.0.0.1"],
        hosts: ["127.0.0.1", ...(enabled ? hosts : [])],
      },
    });
  });
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/hosted"));
  const enable = page.getByRole("button", { name: "Enable hosted access" });
  await expect(enable).toBeVisible();
  await page.getByRole("button", { name: "Remove removed.example.ts.net" }).click();
  await expect(page.getByText("removed.example.ts.net")).toHaveCount(0);
  const draft = page.getByRole("textbox", { name: "Add hostname" });
  await draft.fill("rejected.example.ts.net");
  await page.getByRole("button", { name: "Add host", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "This hostname is not available." }),
  ).toBeVisible();
  await expect(draft).toHaveValue("rejected.example.ts.net");
  await enable.click();
  await expect(enable).toHaveCount(0);
  await expect(draft).toHaveValue("rejected.example.ts.net");
  expect(writes).toEqual([
    { hosts: ["kept.example.ts.net"] },
    { hosts: ["kept.example.ts.net", "rejected.example.ts.net"] },
    { enabled: true, hosts: ["kept.example.ts.net"] },
  ]);
});

for (const editor of ["desktop", "hosted"] as const) {
  test(`${editor} name edits cannot re-enable hosting disabled in another client`, async ({
    page,
    request,
  }) => {
    const url = `${server.baseUrl}/api/v1/hosts`;
    const names = ["retained.example.ts.net", "removed.example.ts.net"];
    const writePolicy = (enabled: boolean) =>
      request.put(url, { headers: auth(), data: { enabled, hosts: names } });
    await expect(await writePolicy(true)).toBeOK();
    if (editor === "desktop") {
      await wireNativeBoundary(page);
      await page.goto(`${server.baseUrl}/#/settings/hosted`);
      await expect(page.getByText("Effective hosts · Hosting on")).toBeVisible();
    } else {
      await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/hosted"));
      await expect(page.getByRole("button", { name: `Remove ${names[1]}` })).toBeVisible();
      await expect(page.getByRole("button", { name: "Enable hosted access" })).toHaveCount(0);
    }

    await expect(await writePolicy(false)).toBeOK();
    const submitted = page.waitForRequest((req) => req.url() === url && req.method() === "PUT");
    if (editor === "desktop") {
      await page.getByLabel("Tailnet or MagicDNS hostnames").fill(names[0]);
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(page.getByText("Effective hosts · Hosting off")).toBeVisible();
    } else {
      await page.getByRole("button", { name: `Remove ${names[1]}` }).click();
      await expect(page.getByRole("button", { name: "Enable hosted access" })).toBeVisible();
    }
    expect((await submitted).postDataJSON()).toEqual({ hosts: [names[0]] });
    const response = await request.get(url, { headers: auth() });
    await expect(response).toBeOK();
    const policy = await response.json();
    expect(policy).toMatchObject({ enabled: false, custom_hosts: [names[0]] });
    expect(policy.hosts).not.toContain(names[0]);
  });
}

test("hosted browser keeps fragment authentication and never offers native controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${server.baseUrl}/capture.html`);
  await expect(page.getByText("Quick Capture is available in Junban desktop.")).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await page.goto(appUrlWithToken(server.baseUrl, server.token));
  await expect(page.getByRole("link", { name: "Skip to main content" })).toHaveCount(1);
  await page.goto(`${server.baseUrl}/settings`);
  await page.getByRole("button", { name: "Hosted", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Allowed hosts" })).toBeVisible();
  await expect(page.getByRole("banner", { name: "Junban window controls" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Quit Junban" })).toHaveCount(0);
  await expect(page.getByLabel("Launch at login")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy token" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to settings" }).click();
  await expect(page.getByRole("button", { name: "About" })).toHaveCount(0);
  await page.getByRole("button", { name: "Features", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeVisible();
  await expect(page.getByLabel("Desktop notifications")).toHaveCount(0);
  await page.getByRole("button", { name: "Back to settings" }).click();
  await page.getByRole("button", { name: "Keyboard", exact: true }).click();
  await expect(page.getByRole("searchbox", { name: "Search shortcuts" })).toBeVisible();
  await expect(page.getByText("Quit Junban", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("junban-access-token") !== null)).toBe(
    true,
  );
});
