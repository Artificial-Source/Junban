import { type Locator, type Page, expect } from "@playwright/test";

/**
 * Dismiss the onboarding modal by clicking "Skip", then wait for the
 * main UI to be ready.  Also marks onboarding_completed via the API so
 * subsequent navigations within the same browser context won't show it again.
 */
export async function dismissOnboarding(page: Page) {
  // Mark completed via API so it doesn't reappear on page refreshes
  await page.request.put("/api/settings/onboarding_completed", {
    data: { value: "true" },
  });

  // If the modal is already visible, click Skip
  const skip = page.getByRole("button", { name: "Skip" });
  if (await skip.isVisible({ timeout: 2000 }).catch(() => false)) {
    await skip.click();
  }
}

/** Navigate to a view via the sidebar. */
export async function navigateTo(page: Page, viewLabel: string) {
  const expectedHeading =
    viewLabel === "Stats"
      ? "Productivity"
      : viewLabel === "Someday"
        ? "Someday / Maybe"
        : viewLabel;

  // Nav buttons may include a count badge (e.g. "Today 2"), so match the button
  // whose accessible name starts with the label.
  const navButton = page
    .getByRole("navigation", { name: "Views" })
    .getByRole("button", { name: new RegExp(`^${viewLabel}`) });

  await expect(navButton).toBeVisible({ timeout: 10000 });
  await expect(navButton).toBeEnabled();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await navButton.click();

    const heading = page.getByRole("heading", { name: expectedHeading, level: 1 });
    if (await heading.isVisible({ timeout: 1500 }).catch(() => false)) {
      return;
    }
  }

  await expect(page.getByRole("heading", { name: expectedHeading, level: 1 })).toBeVisible({
    timeout: 5000,
  });
}

/** Click a sidebar item and retry until its destination renders. */
export async function clickSidebarItemAndWait(button: Locator, target: Locator) {
  await expect(button).toBeVisible({ timeout: 10000 });
  await expect(button).toBeEnabled();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await button.click();

    if (await target.isVisible({ timeout: 2500 }).catch(() => false)) {
      return;
    }
  }

  await expect(target).toBeVisible({ timeout: 10000 });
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
    page.getByRole("group", { name: new RegExp(`^Task: ${title}`) }).first(),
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
    .getByRole("group", { name: new RegExp(`^Task: ${title}`) })
    .first()
    .click();
  // Wait for the detail panel to appear
  await expect(page.getByRole("dialog", { name: "Task details" })).toBeVisible({ timeout: 5000 });
}

/** Close the task detail panel. */
export async function closeTaskDetail(page: Page) {
  await page.getByRole("dialog", { name: "Task details" }).getByLabel("Close").click();
}

/** Reset all feature flags to their default enabled state. */
export async function resetFeatureFlags(page: Page) {
  const flags = [
    "feature_comments",
    "feature_duration",
    "feature_deadlines",
    "feature_sections",
    "feature_kanban",
    "feature_chords",
    "feature_someday",
    "feature_cancelled",
    "feature_stats",
    "feature_matrix",
    "feature_calendar",
    "feature_filters_labels",
    "feature_completed",
    "feature_dopamine_menu",
    "eat_the_frog_enabled",
    "nudge_enabled",
  ];
  await Promise.all(
    flags.map((flag) => page.request.put(`/api/settings/${flag}`, { data: { value: "true" } })),
  );
  await page.request.put("/api/settings/developer_mode", { data: { value: "false" } });
  await page.request.put("/api/settings/saved_filters", { data: { value: "[]" } });
  await page.request.put("/api/settings/sidebar_favorite_views", { data: { value: "" } });
}

/** Activate built-in plugin views used by E2E tests. */
export async function activateBuiltinPlugins(page: Page) {
  const response = await page.request.get("/api/plugins");
  if (!response.ok()) {
    throw new Error(`Failed to list plugins (${response.status()}): ${await response.text()}`);
  }

  const plugins = (await response.json()) as Array<{
    id: string;
    builtin?: boolean;
    enabled?: boolean;
    permissions?: string[];
  }>;

  await Promise.all(
    plugins
      .filter((plugin) => plugin.builtin && !plugin.enabled)
      .map((plugin) =>
        page.request.post(`/api/plugins/${plugin.id}/permissions/approve`, {
          data: { permissions: plugin.permissions ?? [] },
        }),
      ),
  );
}

/** Navigate to a fresh page and dismiss onboarding. */
export async function setupPage(page: Page) {
  await page.goto("/");
  // Reset the database so each test starts with a clean slate
  await page.request.post("/api/test-reset");
  await resetFeatureFlags(page);
  await activateBuiltinPlugins(page);
  await page.reload();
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
}

/** Update a task via API. */
export async function updateTaskViaApi(
  page: Page,
  taskId: string,
  changes: Record<string, unknown>,
) {
  await page.request.patch(`/api/tasks/${taskId}`, { data: changes });
}

/** Add a "blocks" relation between two tasks via API. */
/** Get local date key (YYYY-MM-DD) matching the app's toDateKey format. */
export function localDateKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function addRelationViaApi(page: Page, taskId: string, relatedTaskId: string) {
  await page.request.post(`/api/tasks/${taskId}/relations`, {
    data: { relatedTaskId, type: "blocks" },
  });
}
