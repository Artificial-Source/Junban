import { type APIResponse, type Page, expect } from "@playwright/test";

/**
 * Fixed browser/test time for date-sensitive E2E coverage.
 *
 * Keep this safely away from month/year boundaries so relative-day checks are
 * stable while still exercising a normal weekday.
 */
export const E2E_TEST_NOW = new Date("2025-06-18T10:30:00");

/** Return a deterministic Date offset from the frozen E2E clock. */
export function e2eTestDateOffset(days: number, base: Date = E2E_TEST_NOW): Date {
  const date = new Date(base);
  date.setDate(date.getDate() + days);
  return date;
}

/**
 * Dismiss the onboarding modal by clicking "Skip", then wait for the
 * main UI to be ready.  Also marks onboarding_completed via the API so
 * subsequent navigations within the same browser context won't show it again.
 */
export async function dismissOnboarding(page: Page) {
  // Mark completed via API so it doesn't reappear on page refreshes
  await setAppSettingViaApi(page, "onboarding_completed", "true");

  // If the modal is already visible, click Skip
  const skip = page.getByRole("button", { name: "Skip" });
  if (await skip.isVisible({ timeout: 2000 }).catch(() => false)) {
    await skip.click();
  }
}

/** Navigate to a view via the sidebar. */
export async function navigateTo(page: Page, viewLabel: string) {
  const escapedLabel = viewLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const namePattern = new RegExp(`^${escapedLabel}(?:\\s|$)`);
  const navigation = page.getByRole("navigation", { name: "Views" });
  const button = navigation.getByRole("button", { name: namePattern }).first();

  await expect(button).toBeVisible({ timeout: 10000 });
  await expect(async () => {
    await button.click();
    await expect(button).toHaveAttribute("aria-current", "page", { timeout: 1000 });
  }).toPass({ timeout: 5000 });
}

/** Create a task using the task input field. */
export async function createTask(page: Page, text: string) {
  const input = page.getByPlaceholder(/Add a task/i);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
  // Wait for the task to appear in the list
  const title = text.replace(/\s*[#~!@+p]\S*/g, "").trim();
  await expect(
    page.getByRole("button", { name: new RegExp(`^Task: ${title}$`) }).first(),
  ).toBeVisible({
    timeout: 5000,
  });
}

/** Open settings modal and navigate to a specific tab. */
export async function openSettings(page: Page, tab?: string) {
  await page.getByRole("button", { name: "Settings" }).click();
  if (tab) {
    await page.getByRole("button", { name: tab, exact: true }).click();
  }
}

/** Close the settings modal. */
export async function closeSettings(page: Page) {
  await page.getByLabel("Close settings").click();
}

/** Open a task's detail panel by clicking on its title. */
export async function openTaskDetail(page: Page, title: string) {
  await page
    .getByRole("button", { name: new RegExp(`^Task: ${title}$`) })
    .first()
    .click();
  // Wait for the detail panel to appear
  await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible({ timeout: 5000 });
}

/** Close the task detail panel. */
export async function closeTaskDetail(page: Page) {
  await page.getByRole("dialog", { name: "Task details" }).getByLabel("Close").click();
}

async function expectApiSuccess(response: APIResponse, action: string): Promise<void> {
  if (!response.ok()) {
    throw new Error(`${action} failed (${response.status()}): ${await response.text()}`);
  }
}

/** Set an app setting through the supported API and assert the response. */
export async function setAppSettingViaApi(page: Page, key: string, value: string) {
  const response = await page.request.put(`/api/settings/${encodeURIComponent(key)}`, {
    data: { value },
  });
  await expectApiSuccess(response, `setAppSettingViaApi(${key})`);
}

/** Activate an opt-in built-in through the supported permission approval API. */
export async function activateBuiltinPlugin(page: Page, pluginId: string) {
  const listResponse = await page.request.get("/api/plugins");
  await expectApiSuccess(listResponse, "list plugins");
  const plugins = (await listResponse.json()) as Array<{
    id: string;
    builtin: boolean;
    permissions: string[];
  }>;
  const plugin = plugins.find((candidate) => candidate.id === pluginId);
  expect(plugin, `Built-in plugin ${pluginId} should be discovered`).toBeDefined();
  expect(plugin?.builtin).toBe(true);

  const response = await page.request.post(
    `/api/plugins/${encodeURIComponent(pluginId)}/permissions/approve`,
    { data: { permissions: plugin?.permissions ?? [] } },
  );
  await expectApiSuccess(response, `activate built-in plugin ${pluginId}`);
}

/** Disable an opt-in built-in and remove its stored approval. */
export async function revokeBuiltinPlugin(page: Page, pluginId: string) {
  const response = await page.request.post(
    `/api/plugins/${encodeURIComponent(pluginId)}/permissions/revoke`,
  );
  await expectApiSuccess(response, `revoke built-in plugin ${pluginId}`);
}

/** Bootstrap the local runtime API session used by page.request helpers. */
export async function ensureApiSession(page: Page) {
  const response = await page.request.get("/api/session-token");
  expect(response.ok()).toBe(true);
}

/** Navigate to a fresh page and dismiss onboarding. */
export async function setupPage(page: Page) {
  await page.clock.setFixedTime(E2E_TEST_NOW);
  // page.request shares cookies with the browser context, so bootstrap auth and
  // reset state before the app makes its first authenticated API requests.
  await ensureApiSession(page);
  const reset = await page.request.post("/api/test-reset");
  await expectApiSuccess(reset, "reset E2E state");
  await setAppSettingViaApi(page, "onboarding_completed", "true");
  await page.goto("/");
  await dismissOnboarding(page);
  // Wait for the main content to render
  await expect(page.getByText("Inbox").first()).toBeVisible({ timeout: 10000 });
}

/** Create a project via API. */
export async function createProjectViaApi(
  page: Page,
  name: string,
  opts?: { color?: string; viewStyle?: string },
) {
  const response = await page.request.post("/api/projects", {
    data: {
      name,
      color: opts?.color ?? "#3b82f6",
      viewStyle: opts?.viewStyle ?? "list",
    },
  });
  return response.json();
}

/** Create a task via API (bypasses the UI). Returns the created task. */
export async function createTaskViaApi(
  page: Page,
  title: string,
  opts?: {
    dueDate?: string;
    priority?: number;
    projectId?: string;
    estimatedMinutes?: number;
    deadline?: string;
    isSomeday?: boolean;
    tags?: string[];
  },
) {
  const normalizedDueDate =
    opts?.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.dueDate)
      ? new Date(`${opts.dueDate}T00:00:00`).toISOString()
      : opts?.dueDate;

  const response = await page.request.post("/api/tasks", {
    data: {
      title,
      dueTime: false,
      tags: opts?.tags ?? [],
      ...opts,
      dueDate: normalizedDueDate,
    },
  });

  if (!response.ok()) {
    throw new Error(`createTaskViaApi failed (${response.status()}): ${await response.text()}`);
  }

  return response.json();
}

/** Complete a task via API. */
export async function completeTaskViaApi(page: Page, taskId: string) {
  const response = await page.request.post(`/api/tasks/${taskId}/complete`);
  if (!response.ok()) {
    throw new Error(`completeTaskViaApi failed (${response.status()}): ${await response.text()}`);
  }

  const update = await page.request.patch(`/api/tasks/${taskId}`, {
    data: { completedAt: E2E_TEST_NOW.toISOString() },
  });
  if (!update.ok()) {
    throw new Error(
      `completeTaskViaApi timestamp patch failed (${update.status()}): ${await update.text()}`,
    );
  }

  return update.json();
}

/** Update a task via API. */
export async function updateTaskViaApi(
  page: Page,
  taskId: string,
  changes: Record<string, unknown>,
) {
  await page.request.patch(`/api/tasks/${taskId}`, { data: changes });
}

/** Get local date key (YYYY-MM-DD) matching the app's toDateKey format. */
export function localDateKey(d: Date = E2E_TEST_NOW): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Get a local date key offset from the deterministic E2E clock. */
export function localDateKeyOffset(days: number): string {
  return localDateKey(e2eTestDateOffset(days));
}

/** Add a "blocks" relation between two tasks via API. */
export async function addRelationViaApi(page: Page, taskId: string, relatedTaskId: string) {
  await page.request.post(`/api/tasks/${taskId}/relations`, {
    data: { relatedTaskId, type: "blocks" },
  });
}
