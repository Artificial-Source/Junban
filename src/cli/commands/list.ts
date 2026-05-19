import type { AppServices } from "../../bootstrap.js";
import type { TaskFilter } from "../../core/filters.js";
import type { TaskStatus } from "../../core/types.js";
import { NotFoundError, ValidationError } from "../../core/errors.js";
import { formatTaskRow } from "../formatter.js";
import {
  endOfDayIso,
  parseDateOption,
  parsePositiveIntegerOption,
  parsePriorityOption,
  startOfDayIso,
} from "../options.js";

interface ListOptions {
  today?: boolean;
  project?: string;
  tag?: string;
  search?: string;
  status?: string;
  all?: boolean;
  completed?: boolean;
  cancelled?: boolean;
  priority?: string;
  dueAfter?: string;
  dueBefore?: string;
  limit?: string;
  json?: boolean;
}

export async function listTasks(options: ListOptions, services: AppServices) {
  const filter: TaskFilter = {};
  const status = resolveStatusFilter(options);
  if (status !== "all") {
    filter.status = status;
  }

  if (options.today) {
    if (options.dueAfter || options.dueBefore) {
      throw new ValidationError("Use either --today or --due-after/--due-before, not both.");
    }
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    filter.dueAfter = todayStart.toISOString();
    filter.dueBefore = todayEnd.toISOString();
  }

  if (options.priority) {
    filter.priority = parsePriorityOption(options.priority);
  }

  if (options.dueAfter) {
    const parsed = parseDateOption(options.dueAfter, "due-after date");
    filter.dueAfter = parsed.hasTime ? parsed.date.toISOString() : startOfDayIso(parsed.date);
  }

  if (options.dueBefore) {
    const parsed = parseDateOption(options.dueBefore, "due-before date");
    filter.dueBefore = parsed.hasTime ? parsed.date.toISOString() : endOfDayIso(parsed.date);
  }

  if (options.tag) {
    filter.tag = options.tag;
  }

  if (options.search) {
    filter.search = options.search;
  }

  if (options.project) {
    const project = await services.projectService.getByName(options.project);
    if (project) {
      filter.projectId = project.id;
    } else {
      throw new NotFoundError("Project", options.project);
    }
  }

  let tasks = await services.taskService.list(filter);
  if (options.limit) {
    tasks = tasks.slice(0, parsePositiveIntegerOption(options.limit, "Limit"));
  }

  if (options.json) {
    console.log(JSON.stringify(tasks, null, 2));
    return;
  }

  if (tasks.length === 0) {
    console.log("No tasks found.");
    return;
  }

  const projectNames = await getProjectNamesById(services);
  for (const task of tasks) {
    console.log(formatTaskRow(task, { projectName: projectNames.get(task.projectId ?? "") }));
  }
}

function resolveStatusFilter(options: ListOptions): TaskStatus | "all" {
  const requested: Array<TaskStatus | "all"> = [];

  if (options.status) {
    const status = options.status.toLowerCase();
    if (!["pending", "completed", "cancelled", "all"].includes(status)) {
      throw new ValidationError("Status must be pending, completed, cancelled, or all.");
    }
    requested.push(status as TaskStatus | "all");
  }
  if (options.all) requested.push("all");
  if (options.completed) requested.push("completed");
  if (options.cancelled) requested.push("cancelled");

  if (requested.length > 1) {
    throw new ValidationError("Use only one status filter.");
  }

  return requested[0] ?? "pending";
}

async function getProjectNamesById(services: AppServices): Promise<Map<string, string>> {
  const projects = await services.projectService.list();
  return new Map(projects.map((project) => [project.id, project.name]));
}
