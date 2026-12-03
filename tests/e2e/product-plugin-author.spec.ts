import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { components } from "../../src/ui/api/generated";
import type {
  AppSettingsResponse,
  CreateTaskRequest,
  MutationResponse,
  TaskListResponse,
} from "../../src/ui/api/types";
import { appUrlWithToken, startServer, type ServerContext } from "./fixtures";

const PLUGINS = "/plugins";
const artifactDir = process.env.JUNBAN_AUTHOR_PLUGIN_DIR;
const permissions = [
  { capability: "tasks:read", scope: {} },
  { capability: "ui:panel", scope: {} },
];
type Preview = components["schemas"]["PluginPackagePreviewResponse"];
type Installed = components["schemas"]["InstalledPluginDto"];
type Contributions = components["schemas"]["PluginContributionListResponse"];

let server: ServerContext;
test.beforeEach(async () => {
  server = await startServer({ seed: false });
});
test.afterEach(async () => server?.cleanup());

async function api<T>(path: string, method = "GET", data?: unknown, status = 200): Promise<T> {
  const bytes = data instanceof Uint8Array;
  const response = await fetch(`${server.baseUrl}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${server.token}`,
      Origin: server.baseUrl,
      ...(data === undefined
        ? {}
        : { "Content-Type": bytes ? "application/octet-stream" : "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
    },
    body: data === undefined ? undefined : bytes ? new Uint8Array(data) : JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  expect(response.status, `${method} ${path.split("?")[0]}`).toBe(status);
  return response.json() as Promise<T>;
}

async function openExtensions(page: Page) {
  await page.goto(appUrlWithToken(server.baseUrl, server.token, "/settings/plugins"));
  await expect(page.getByRole("button", { name: "Browse Community Plugins" })).toBeVisible();
}

async function allowCommunityInThisFixture(page: Page) {
  await page.getByRole("button", { name: "Turn off Restricted Mode" }).click();
  const safety = page.getByRole("dialog", { name: "Enable community plugins?" });
  await safety.getByRole("button", { name: "I understand, enable" }).click();
  await expect(safety).toHaveCount(0);
}

async function inspect(stem: string, pluginId: string) {
  const bytes = await readFile(join(artifactDir!, `${stem}.jbp`));
  const publicKey = await readFile(join(artifactDir!, `${stem}.pub`));
  const preview = await api<Preview>(`${PLUGINS}/packages/inspect`, "POST", bytes);
  const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  expect(preview).toMatchObject({
    plugin_id: pluginId,
    package_sha256: sha256(bytes),
    publisher_key_id: sha256(publicKey),
    publisher_public_key_base64: publicKey.toString("base64"),
    publisher_trust: "unknown",
    permissions,
    dependencies: [],
  });
  const query = new URLSearchParams({
    expected_plugin_id: preview.plugin_id,
    expected_version: preview.version,
    expected_package_sha256: preview.package_sha256,
    expected_publisher_key_id: preview.publisher_key_id,
    expected_permission_hash: preview.permission_hash,
    expected_compatibility: preview.junban_compatibility,
  });
  return { bytes, query, keyId: preview.publisher_key_id, key: publicKey.toString("base64") };
}

async function noContribution(pluginId: string) {
  const live = await api<Contributions>(`${PLUGINS}/contributions`);
  expect(live.contributions.some((entry) => entry.plugin_id === pluginId)).toBe(false);
}

function pluginPanel(page: Page, pluginId: string) {
  return page.locator(`[data-testid="plugin-panel"][data-plugin-id="${pluginId}"]`);
}

async function seedTask(body: CreateTaskRequest) {
  const { event } = await api<MutationResponse>("/tasks", "POST", body, 201);
  const snapshot = event.snapshot;
  if (snapshot?.resource_type !== "task") throw new Error("Missing task in create receipt");
  return snapshot.task.id;
}

test("Extensions offers the author guide after Browse on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await openExtensions(page);
  const browse = page.getByRole("button", { name: "Browse Community Plugins" });
  const guide = page.getByRole("link", { name: "Make a plugin with AI" });
  await expect(guide).toHaveAttribute(
    "href",
    /^https:\/\/github\.com\/Artificial-Source\/Junban\/blob\/[0-9a-f]{40}\/docs\/plugin-authoring-for-ai\.md$/,
  );
  await browse.focus();
  await page.keyboard.press("Tab");
  await expect(guide).toBeFocused();
  const browseBox = await browse.boundingBox();
  const guideBox = await guide.boundingBox();
  expect(guideBox!.y).toBeGreaterThanOrEqual(browseBox!.y + browseBox!.height);
  expect(guideBox!.height).toBeGreaterThanOrEqual(44);
  expect(await api(`${PLUGINS}/community-policy`)).toMatchObject({ enabled: false });
});

test.describe("external signed plugins", () => {
  test.skip(!artifactDir, "Set JUNBAN_AUTHOR_PLUGIN_DIR to the external signed test artifacts.");

  test("operator review denies untrusted, mismatched and stale authority before a separate enable", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    const pluginId = "starter-panel";
    const path = `${PLUGINS}/${pluginId}`;
    const { bytes, query, keyId, key } = await inspect("starter-panel", pluginId);
    const install = `${PLUGINS}/packages/install?${query}`;
    await openExtensions(page);
    const restricted = page.getByRole("button", { name: "Turn off Restricted Mode" });
    await restricted.click();
    await page.getByRole("button", { name: "Keep Restricted" }).click();
    expect(await api(`${PLUGINS}/community-policy`)).toMatchObject({ enabled: false });
    expect(await api(`${PLUGINS}/publishers`)).toMatchObject({ publishers: [] });
    await api(install, "POST", bytes, 409);
    await api(path, "GET", undefined, 404);
    await noContribution(pluginId);

    await allowCommunityInThisFixture(page);
    await api(install, "POST", bytes, 409);
    await api(path, "GET", undefined, 404);
    await api(`${PLUGINS}/publishers/${keyId}`, "PUT", { public_key_base64: key });
    for (const [field, wrong] of Object.entries({
      expected_plugin_id: "a-different-plugin",
      expected_version: "9.9.9",
      expected_package_sha256: "0".repeat(64),
      expected_publisher_key_id: "0".repeat(64),
      expected_permission_hash: "0".repeat(64),
      expected_compatibility: "^2.0",
    })) {
      const mismatched = new URLSearchParams(query);
      mismatched.set(field, wrong);
      expect(
        await api(`${PLUGINS}/packages/install?${mismatched}`, "POST", bytes, 409),
      ).toMatchObject({ error: { code: "plugin_confirmation_mismatch" } });
    }
    await api(path, "GET", undefined, 404);

    await api(install, "POST", bytes);
    const first = await api<Installed>(path);
    expect(first).toMatchObject({ desired_enabled: false, granted_permissions: [] });
    await api(path, "DELETE");
    await api(install, "POST", bytes);
    const installed = await api<Installed>(path);
    expect(installed.package_generation).toBeGreaterThan(first.package_generation);
    await api(
      `${path}/grants`,
      "PUT",
      { package_generation: first.package_generation, permissions },
      409,
    );
    expect(await api<Installed>(path)).toMatchObject({
      desired_enabled: false,
      granted_permissions: [],
    });
    await noContribution(pluginId);

    const card = page.getByTestId(`plugin-card-${pluginId}`);
    const toggle = card.getByRole("checkbox", { name: "Pending Task Preview" });
    await card.getByRole("button", { name: "Expand Pending Task Preview" }).click();
    await card.getByRole("button", { name: "Approve Permissions" }).click();
    const review = page.getByRole("dialog", { name: "Plugin Permissions" });
    await review.getByRole("button", { name: "Cancel" }).click();
    expect(await api<Installed>(path)).toMatchObject({
      desired_enabled: false,
      granted_permissions: [],
    });
    await card.getByRole("button", { name: "Approve Permissions" }).click();
    await review.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(review).toHaveCount(0);
    expect(await api<Installed>(path)).toMatchObject({
      desired_enabled: false,
      granted_permissions: permissions,
    });
    await noContribution(pluginId);
    await expect(toggle).not.toBeChecked();
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(card.getByText("Active", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(pluginPanel(page, pluginId).getByText("No pending tasks.")).toBeVisible();
    if (process.env.JUNBAN_AUTHOR_VISUAL_DIR) {
      await page.screenshot({
        path: join(
          process.env.JUNBAN_AUTHOR_VISUAL_DIR,
          "extensions-starter-panel-desktop-light.png",
        ),
      });
    }
  });

  for (const language of ["rust", "typescript"] as const) {
    test(`guide-only ${language} guest shows the exact weekly count, then disappears after disable`, async ({
      page,
    }) => {
      const stem = `weekly-${language}`;
      // The independent author supplies the display wording, not the expected number.
      const { pluginId, countText } = JSON.parse(
        await readFile(join(artifactDir!, `${stem}.json`), "utf8"),
      ) as { pluginId: string; countText: string };
      expect(pluginId).toMatch(/^[a-z0-9-]+$/);
      expect(countText).toContain("{count}");
      const { from, before } = await seedWeeklyFixture();
      const { bytes, query, keyId, key } = await inspect(stem, pluginId);
      const path = `${PLUGINS}/${pluginId}`;
      await openExtensions(page);
      await allowCommunityInThisFixture(page);
      await api(`${PLUGINS}/publishers/${keyId}`, "PUT", { public_key_base64: key });
      await api(`${PLUGINS}/packages/install?${query}`, "POST", bytes);
      const installed = await api<Installed>(path);
      expect(installed).toMatchObject({ desired_enabled: false, granted_permissions: [] });
      await api(`${path}/grants`, "PUT", {
        package_generation: installed.package_generation,
        permissions,
      });
      await noContribution(pluginId);
      const card = page.getByTestId(`plugin-card-${pluginId}`);
      const toggle = card.getByRole("checkbox", { name: installed.name });
      await toggle.focus();
      await page.keyboard.press("Space");
      // Cold component startup can outlast an ordinary DOM assertion. Wait for the
      // operator-visible state within the normal test deadline, regardless of transport.
      await card.getByText("Active", { exact: true }).waitFor({ state: "visible" });
      await expect(page.getByText("Request timed out", { exact: true })).toHaveCount(0);
      await expect(page.getByText(/^Junban couldn't confirm the change\./)).toHaveCount(0);
      await page.getByRole("button", { name: "Close settings" }).click();
      const panel = pluginPanel(page, pluginId);
      const expected = countText
        .replace("{count}", "9")
        .replace("{from}", from)
        .replace("{before}", before);
      await expect(panel.getByText(expected, { exact: true })).toBeVisible();
      await expect(panel).toContainText(from);
      await expect(panel).toContainText(before);
      await test.info().attach(`${stem}-visible.png`, {
        body: await panel.screenshot(),
        contentType: "image/png",
      });

      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await page.getByRole("button", { name: "Extensions", exact: true }).click();
      await toggle.focus();
      await page.keyboard.press("Space");
      await expect(toggle).not.toBeChecked();
      await page.getByRole("button", { name: "Close settings" }).click();
      await expect(panel).toHaveCount(0);
      await noContribution(pluginId);
      await api(path, "DELETE");
    });
  }
});

async function seedWeeklyFixture() {
  const { date_time } = await api<AppSettingsResponse>("/settings");
  await api("/settings", "PATCH", { date_time: { ...date_time, week_start: "monday" } });
  const { as_of_date: today } = await api<TaskListResponse>("/tasks?limit=1");
  const temporal = await api<{ time_zone: string }>("/settings/temporal");
  const monday = new Date(`${today}T12:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  // The acceptance command sets TZ=America/New_York. Monday midnight is unambiguous there.
  expect(temporal.time_zone).toBe("America/New_York");
  const offset = new Intl.DateTimeFormat("en-US", {
    timeZone: temporal.time_zone,
    timeZoneName: "longOffset",
  })
    .formatToParts(monday)
    .find((part) => part.type === "timeZoneName")!
    .value.slice(3);
  const from = monday.toISOString().slice(0, 10);
  const midnight = Date.parse(`${from}T00:00:00${offset}`);
  monday.setUTCDate(monday.getUTCDate() + 7);
  const before = monday.toISOString().slice(0, 10);
  const finish = (taskId: string) => api<MutationResponse>(`/tasks/${taskId}/complete`, "POST");

  await finish(await seedTask({ title: "Completed before installing the plugin" }));
  const edited = await seedTask({ title: "Completed, then edited" });
  await finish(edited);
  const parent = await seedTask({ title: "Cascade parent" });
  await seedTask({ title: "Cascade child", parent_id: parent });
  await finish(parent);
  const bulk = await Promise.all([seedTask({ title: "Bulk A" }), seedTask({ title: "Bulk B" })]);
  await api("/tasks/actions", "POST", { action: { type: "complete" }, task_ids: bulk });
  await finish(
    await seedTask({ title: "Repeating task", due_date: today, recurrence_rule: "weekly" }),
  );
  const undone = await finish(await seedTask({ title: "Undone should not count" }));
  await api(`/operations/${undone.event.operation_id}/undo`, "POST");
  const redone = await finish(await seedTask({ title: "Redone counts once" }));
  const undo = await api<MutationResponse>(`/operations/${redone.event.operation_id}/undo`, "POST");
  await api(`/operations/${undo.event.operation_id}/undo`, "POST");
  const lastWeek = await seedTask({ title: "Previous week, later edited" });
  const included = await seedTask({ title: "Completed at local Monday midnight" });
  await finish(lastWeek);
  await finish(included);
  await server.rewriteCompletionTimes([
    { taskId: lastWeek, completedAt: new Date(midnight - 1_000).toISOString() },
    { taskId: included, completedAt: new Date(midnight).toISOString() },
  ]);
  await api(`/tasks/${edited}`, "PATCH", { title: "Edited this week, still completed" });
  await api(`/tasks/${lastWeek}`, "PATCH", { title: "Edited this week but completed last week" });

  const { tasks, next_cursor } = await api<TaskListResponse>("/tasks?status=completed&limit=100");
  expect(next_cursor).toBeUndefined();
  expect(tasks.map(({ title }) => title).sort()).toEqual([
    "Bulk A",
    "Bulk B",
    "Cascade child",
    "Cascade parent",
    "Completed at local Monday midnight",
    "Completed before installing the plugin",
    "Edited this week but completed last week",
    "Edited this week, still completed",
    "Redone counts once",
    "Repeating task",
  ]);
  expect(tasks.filter(({ completed_at }) => Date.parse(completed_at!) >= midnight)).toHaveLength(9);
  return { from, before };
}
