import { type APIRequestContext } from "@playwright/test";

/**
 * Synthetic, non-sensitive demo workspace for README screenshots.
 *
 * Everything is seeded through supported API paths (test-reset, settings, plugin
 * permission approval, projects, sections, tags, tasks, comments, relations). No
 * real token, hostname, personal path, email, or credential is used. Due dates
 * are strict `YYYY-MM-DD` floating calendar dates so they classify identically
 * regardless of timezone; completion timestamps are noon-UTC instants so they
 * land on the same local calendar day in the capture runtime.
 */

/** Frozen capture "today": Wednesday, 2025-06-18. Stable across re-runs. */
export const CAPTURE_NOW = new Date("2025-06-18T10:30:00");
const TODAY_KEY = "2025-06-18";

/** Floating calendar-day key offset from the frozen capture date. */
function dayKey(offset: number): string {
  const [y, m, d] = TODAY_KEY.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/** Noon-UTC instant that lands on the given capture-day offset. */
function completedAt(dayOffset: number): string {
  return `${dayKey(dayOffset)}T12:00:00.000Z`;
}

export interface SeededWorkspace {
  projects: { website: string; docs: string; community: string };
  sections: { backlog: string; inProgress: string; done: string };
  richTaskId: string;
  blockedTaskId: string;
}

async function api(
  request: APIRequestContext,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  data?: unknown,
): Promise<unknown> {
  const response = await request.fetch(path, {
    method,
    data,
    headers: { "Content-Type": "application/json" },
  });
  const text = await response.text();
  if (!response.ok()) {
    throw new Error(`${method} ${path} failed (${response.status()}): ${text}`);
  }
  return text ? JSON.parse(text) : undefined;
}

const post = (request: APIRequestContext, path: string, data?: unknown) =>
  api(request, "POST", path, data);
const put = (request: APIRequestContext, path: string, data?: unknown) =>
  api(request, "PUT", path, data);
const patch = (request: APIRequestContext, path: string, data?: unknown) =>
  api(request, "PATCH", path, data);

interface Created {
  id: string;
  [key: string]: unknown;
}

async function setSetting(request: APIRequestContext, key: string, value: string): Promise<void> {
  await put(request, `/api/settings/${encodeURIComponent(key)}`, { value });
}

async function createProject(
  request: APIRequestContext,
  name: string,
  color: string,
  viewStyle: "list" | "board",
): Promise<string> {
  const created = (await post(request, "/api/projects", { name, color, viewStyle })) as Created;
  return created.id;
}

async function createSection(
  request: APIRequestContext,
  projectId: string,
  name: string,
): Promise<string> {
  const created = (await post(request, "/api/sections", { projectId, name })) as Created;
  return created.id;
}

async function createTag(request: APIRequestContext, name: string, color: string): Promise<void> {
  await post(request, "/api/tags", { name, color });
}

interface TaskSeed {
  title: string;
  projectId?: string;
  sectionId?: string;
  priority?: number;
  dueDate?: string;
  tags?: string[];
  estimatedMinutes?: number;
  actualMinutes?: number;
  recurrence?: string;
  description?: string;
  parentId?: string;
  isSomeday?: boolean;
}

async function createTask(request: APIRequestContext, seed: TaskSeed): Promise<string> {
  const created = (await post(request, "/api/tasks", {
    title: seed.title,
    projectId: seed.projectId ?? null,
    sectionId: seed.sectionId ?? null,
    priority: seed.priority ?? null,
    dueDate: seed.dueDate ?? null,
    dueTime: false,
    tags: seed.tags ?? [],
    estimatedMinutes: seed.estimatedMinutes ?? null,
    actualMinutes: seed.actualMinutes ?? null,
    recurrence: seed.recurrence ?? null,
    description: seed.description ?? null,
    parentId: seed.parentId ?? null,
    isSomeday: seed.isSomeday ?? false,
  })) as Created;
  return created.id;
}

async function completeAt(
  request: APIRequestContext,
  taskId: string,
  dayOffset: number,
): Promise<void> {
  await patch(request, `/api/tasks/${taskId}`, {
    status: "completed",
    completedAt: completedAt(dayOffset),
  });
}

async function addComment(
  request: APIRequestContext,
  taskId: string,
  content: string,
): Promise<void> {
  await post(request, `/api/tasks/${taskId}/comments`, { content });
}

/**
 * Reset to a clean disposable database and seed one coherent open-source release
 * workspace. Safe to re-run: it wipes the disposable DB first.
 */
export async function seedWorkspace(request: APIRequestContext): Promise<SeededWorkspace> {
  await post(request, "/api/test-reset");

  // General settings for a clean, stable capture.
  await setSetting(request, "onboarding_completed", "true");
  await setSetting(request, "reduce_animations", "true");
  await setSetting(request, "week_start", "monday");
  await setSetting(request, "date_format", "short");
  await setSetting(request, "feature_calendar", "true");
  await setSetting(request, "feature_stats", "true");
  await setSetting(request, "feature_matrix", "true");
  await setSetting(request, "feature_comments", "true");

  // Activate the opt-in built-in views through the supported permission API.
  for (const pluginId of ["calendar", "matrix", "stats"]) {
    const plugins = (await api(request, "GET", "/api/plugins")) as Array<{
      id: string;
      permissions: string[];
    }>;
    const plugin = plugins.find((candidate) => candidate.id === pluginId);
    if (!plugin) throw new Error(`Built-in plugin ${pluginId} not discovered`);
    await post(request, `/api/plugins/${pluginId}/permissions/approve`, {
      permissions: plugin.permissions,
    });
  }

  // Projects
  const website = await createProject(request, "Website Redesign", "#6366f1", "board");
  const docs = await createProject(request, "Documentation", "#10b981", "list");
  const community = await createProject(request, "Community", "#f59e0b", "list");

  // Tags (explicit colors so the gallery reads cleanly)
  await createTag(request, "frontend", "#6366f1");
  await createTag(request, "backend", "#10b981");
  await createTag(request, "docs", "#f59e0b");
  await createTag(request, "design", "#ec4899");
  await createTag(request, "bug", "#ef4444");
  await createTag(request, "review", "#8b5cf6");
  await createTag(request, "community", "#0ea5e9");

  // Board sections for the Website Redesign project. Three sections keep the
  // board within the 1440px viewport (the always-present "No section" column is
  // scrolled out of view at capture time so the populated columns are visible).
  const backlog = await createSection(request, website, "Backlog");
  const inProgress = await createSection(request, website, "In Progress");
  const done = await createSection(request, website, "Done");

  // ── Today's tasks (due 2025-06-18) ──
  await createTask(request, {
    title: "Review accessibility audit findings",
    projectId: website,
    priority: 1,
    dueDate: dayKey(0),
    tags: ["frontend", "review"],
    estimatedMinutes: 45,
  });
  const blockedTaskId = await createTask(request, {
    title: "Draft v1.1 release notes",
    projectId: docs,
    priority: 2,
    dueDate: dayKey(0),
    tags: ["docs"],
    estimatedMinutes: 30,
  });
  await createTask(request, {
    title: "Reply to plugin API discussion",
    projectId: community,
    priority: 3,
    dueDate: dayKey(0),
    tags: ["community"],
    estimatedMinutes: 20,
  });
  await createTask(request, {
    title: "Fix calendar timezone edge case",
    projectId: website,
    priority: 1,
    dueDate: dayKey(0),
    tags: ["backend", "bug"],
    estimatedMinutes: 90,
  });
  await createTask(request, {
    title: "Prepare community call agenda",
    projectId: community,
    priority: 2,
    dueDate: dayKey(0),
    tags: ["community", "docs"],
    estimatedMinutes: 25,
    recurrence: "weekly",
  });
  await createTask(request, {
    title: "Triage incoming issues",
    projectId: community,
    priority: 3,
    dueDate: dayKey(0),
    tags: ["community"],
    estimatedMinutes: 15,
    recurrence: "daily",
  });

  // ── Overdue tasks (populate the Today overdue section) ──
  await createTask(request, {
    title: "Merge dark mode tokens pull request",
    projectId: website,
    priority: 2,
    dueDate: dayKey(-1),
    tags: ["frontend", "review"],
    sectionId: inProgress,
  });
  await createTask(request, {
    title: "Update onboarding copy",
    projectId: docs,
    priority: 3,
    dueDate: dayKey(-2),
    tags: ["docs"],
  });

  // ── Upcoming tasks (populate the calendar week ahead) ──
  await createTask(request, {
    title: "Publish plugin author guide",
    projectId: docs,
    priority: 2,
    dueDate: dayKey(1),
    tags: ["docs"],
    estimatedMinutes: 60,
  });
  await createTask(request, {
    title: "Host weekly community call",
    projectId: community,
    priority: 2,
    dueDate: dayKey(1),
    tags: ["community"],
    recurrence: "weekly",
  });
  await createTask(request, {
    title: "Record product demo video",
    projectId: community,
    priority: 2,
    dueDate: dayKey(2),
    tags: ["community"],
    estimatedMinutes: 90,
  });
  await createTask(request, {
    title: "Design Stats empty state",
    projectId: website,
    priority: 2,
    dueDate: dayKey(2),
    tags: ["design", "frontend"],
    estimatedMinutes: 45,
  });

  // ── Rich task for the task-detail screenshot ──
  const richTaskId = await createTask(request, {
    title: "Ship v1.1 release documentation",
    projectId: docs,
    priority: 1,
    dueDate: dayKey(0),
    tags: ["docs", "review"],
    estimatedMinutes: 120,
    description: [
      "## Goal",
      "",
      "Publish cohesive v1.1 documentation before the community call on Thursday.",
      "",
      "## Scope",
      "",
      "- Refresh the README screenshot gallery",
      "- Document the completion API contract",
      "- Add migration notes for plugin authors",
      "",
      "> Coordinate with the release lead before publishing anything live.",
    ].join("\n"),
  });
  // Subtasks (one already complete to show progress)
  const subDone = await createTask(request, {
    title: "Document the completion API contract",
    parentId: richTaskId,
    priority: 2,
  });
  await completeAt(request, subDone, 0);
  await createTask(request, { title: "Refresh README screenshot gallery", parentId: richTaskId });
  await createTask(request, { title: "Add plugin migration notes", parentId: richTaskId });
  // Comments
  await addComment(
    request,
    richTaskId,
    "Screenshots should lead with the dark theme in the gallery.",
  );
  await addComment(
    request,
    richTaskId,
    "Make sure the API examples match the actual response shapes.",
  );
  // Relation: this task blocks the release notes task
  await post(request, `/api/tasks/${richTaskId}/relations`, {
    relatedTaskId: blockedTaskId,
    type: "blocks",
  });

  // ── Board-only tasks (Website Redesign columns) ──
  await createTask(request, {
    title: "Add quick-capture keyboard shortcut",
    projectId: website,
    sectionId: backlog,
    priority: 3,
    tags: ["frontend"],
  });
  await createTask(request, {
    title: "Research Tauri v2 autostart API",
    projectId: website,
    sectionId: backlog,
    priority: 2,
    tags: ["backend"],
  });
  await createTask(request, {
    title: "Redesign empty states",
    projectId: website,
    sectionId: inProgress,
    priority: 2,
    tags: ["design", "frontend"],
    estimatedMinutes: 60,
  });
  await createTask(request, {
    title: "Migrate to Tailwind v4 tokens",
    projectId: website,
    sectionId: inProgress,
    priority: 1,
    tags: ["frontend"],
  });
  await createTask(request, {
    title: "Polish onboarding flow",
    projectId: website,
    sectionId: backlog,
    priority: 2,
    tags: ["frontend", "review"],
  });
  const boardDone = await createTask(request, {
    title: "Ship dark mode token system",
    projectId: website,
    sectionId: done,
    priority: 2,
    tags: ["frontend", "design"],
    estimatedMinutes: 120,
    actualMinutes: 135,
  });
  await completeAt(request, boardDone, -4);

  // ── Completed history for productivity stats (last 7 days, no due dates) ──
  const history: Array<{ title: string; est: number; actual: number; day: number }> = [
    { title: "Set up CI release workflow", est: 60, actual: 75, day: -6 },
    { title: "Write plugin sandbox docs", est: 90, actual: 80, day: -6 },
    { title: "Add Markdown storage backend", est: 180, actual: 150, day: -5 },
    { title: "Implement task completion receipts", est: 120, actual: 140, day: -4 },
    { title: "Design Today view header", est: 45, actual: 40, day: -4 },
    { title: "Add voice activity detection", est: 90, actual: 110, day: -3 },
    { title: "Migrate to Drizzle ORM", est: 240, actual: 220, day: -2 },
    { title: "Build command palette", est: 60, actual: 55, day: -2 },
    { title: "Write setup guide", est: 90, actual: 100, day: -2 },
    { title: "Add MCP server bridge", est: 120, actual: 130, day: -1 },
    { title: "Implement bulk task operations", est: 150, actual: 140, day: -1 },
    { title: "Create plugin example gallery", est: 45, actual: 50, day: 0 },
    { title: "Document idempotency contract", est: 90, actual: 85, day: 0 },
  ];
  for (const item of history) {
    const id = await createTask(request, {
      title: item.title,
      estimatedMinutes: item.est,
      actualMinutes: item.actual,
    });
    await completeAt(request, id, item.day);
  }

  return {
    projects: { website, docs, community },
    sections: { backlog, inProgress, done },
    richTaskId,
    blockedTaskId,
  };
}
