/**
 * MCP resource registration.
 * Provides read-only access to Junban data: tasks, projects, tags, and stats.
 *
 * Static resources:
 *   junban://tasks/pending, junban://tasks/today, junban://tasks/overdue
 *   junban://projects, junban://tags, junban://stats/today
 *
 * Dynamic resource templates:
 *   junban://tasks/{taskId}, junban://projects/{projectId}
 */

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AppServices } from "../bootstrap.js";
import {
  calendarDayKey,
  currentCalendarDayKey,
  shiftCalendarDayKey,
} from "../utils/calendar-day.js";

/** Summarize a task for resource responses (drop heavy fields). */
function summarizeTask(t: {
  id: string;
  title: string;
  status: string;
  priority: number | null;
  dueDate: string | null;
  projectId: string | null;
  tags: Array<{ name: string }>;
  estimatedMinutes?: number | null;
}) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    dueDate: t.dueDate,
    projectId: t.projectId,
    tags: t.tags.map((tag) => tag.name),
    estimatedMinutes: t.estimatedMinutes ?? null,
  };
}

export function registerMcpResources(server: McpServer, services: AppServices): void {
  const { taskService, projectService, tagService } = services;

  // --- Static resources ---

  server.registerResource(
    "pending_tasks",
    "junban://tasks/pending",
    { description: "All pending tasks", mimeType: "application/json" },
    async () => {
      const tasks = await taskService.list({ status: "pending" });
      return {
        contents: [
          {
            uri: "junban://tasks/pending",
            mimeType: "application/json",
            text: JSON.stringify(tasks.map(summarizeTask)),
          },
        ],
      };
    },
  );

  server.registerResource(
    "today_tasks",
    "junban://tasks/today",
    {
      description:
        "Tasks due on or before the current UTC calendar day (includes overdue tasks). Date-only values stay floating; timestamps are classified in UTC because MCP cannot know a remote browser timezone.",
      mimeType: "application/json",
    },
    async () => {
      const today = currentCalendarDayKey(new Date(), "utc");
      const pending = await taskService.list({ status: "pending" });
      const todayTasks = pending.filter((t) => {
        const dueDay = t.dueDate ? calendarDayKey(t.dueDate, "utc") : null;
        return dueDay !== null && dueDay <= today;
      });
      return {
        contents: [
          {
            uri: "junban://tasks/today",
            mimeType: "application/json",
            text: JSON.stringify(todayTasks.map(summarizeTask)),
          },
        ],
      };
    },
  );

  server.registerResource(
    "overdue_tasks",
    "junban://tasks/overdue",
    {
      description:
        "Tasks due before the current UTC calendar day. Date-only values stay floating; timestamps are classified in UTC because MCP cannot know a remote browser timezone.",
      mimeType: "application/json",
    },
    async () => {
      const today = currentCalendarDayKey(new Date(), "utc");
      const pending = await taskService.list({ status: "pending" });
      const overdue = pending.filter((t) => {
        const dueDay = t.dueDate ? calendarDayKey(t.dueDate, "utc") : null;
        return dueDay !== null && dueDay < today;
      });
      return {
        contents: [
          {
            uri: "junban://tasks/overdue",
            mimeType: "application/json",
            text: JSON.stringify(overdue.map(summarizeTask)),
          },
        ],
      };
    },
  );

  server.registerResource(
    "all_projects",
    "junban://projects",
    { description: "All non-archived projects", mimeType: "application/json" },
    async () => {
      const projects = await projectService.list();
      const active = projects.filter((p) => !p.archived);
      return {
        contents: [
          {
            uri: "junban://projects",
            mimeType: "application/json",
            text: JSON.stringify(active),
          },
        ],
      };
    },
  );

  server.registerResource(
    "all_tags",
    "junban://tags",
    { description: "All tags", mimeType: "application/json" },
    async () => {
      const tags = await tagService.list();
      return {
        contents: [
          {
            uri: "junban://tags",
            mimeType: "application/json",
            text: JSON.stringify(tags),
          },
        ],
      };
    },
  );

  server.registerResource(
    "today_stats",
    "junban://stats/today",
    {
      description:
        "Productivity stats and completion streak for the current UTC calendar day; MCP cannot infer a remote browser timezone.",
      mimeType: "application/json",
    },
    async () => {
      const today = currentCalendarDayKey(new Date(), "utc");
      const todayStat = services.storage.getDailyStat(today) ?? {
        date: today,
        tasksCompleted: 0,
        tasksCreated: 0,
        minutesTracked: 0,
        streak: 0,
      };
      let streak = 0;
      while (true) {
        const day = shiftCalendarDayKey(today, -streak);
        const stat = services.storage.getDailyStat(day);
        if (!stat || stat.tasksCompleted < 1) break;
        streak++;
      }
      return {
        contents: [
          {
            uri: "junban://stats/today",
            mimeType: "application/json",
            text: JSON.stringify({ ...todayStat, currentStreak: streak }),
          },
        ],
      };
    },
  );

  // --- Dynamic resource templates ---

  server.registerResource(
    "task_detail",
    new ResourceTemplate("junban://tasks/{taskId}", { list: undefined }),
    { description: "Single task detail by ID", mimeType: "application/json" },
    async (uri, variables) => {
      const taskId = variables.taskId as string;
      const task = await taskService.get(taskId);
      if (!task) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify({ error: `Task not found: ${taskId}` }),
            },
          ],
        };
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(task),
          },
        ],
      };
    },
  );

  server.registerResource(
    "project_detail",
    new ResourceTemplate("junban://projects/{projectId}", { list: undefined }),
    { description: "Project detail with its tasks", mimeType: "application/json" },
    async (uri, variables) => {
      const projectId = variables.projectId as string;
      const project = await projectService.get(projectId);
      if (!project) {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify({ error: `Project not found: ${projectId}` }),
            },
          ],
        };
      }
      const tasks = await taskService.list({ projectId });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({
              ...project,
              tasks: tasks.map(summarizeTask),
            }),
          },
        ],
      };
    },
  );
}
