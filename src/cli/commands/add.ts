import { parseTask } from "../../parser/task-parser.js";
import type { AppServices } from "../../bootstrap.js";
import { ValidationError } from "../../core/errors.js";
import { formatTaskRow } from "../formatter.js";

interface AddOptions {
  json?: boolean;
}

export async function addTask(description: string, services: AppServices, options?: AddOptions) {
  if (!description.trim()) {
    throw new ValidationError("Task description is required.");
  }

  const parsed = parseTask(description);

  // Resolve project if present
  let projectId: string | null = null;
  if (parsed.project) {
    const project = await services.projectService.getOrCreate(parsed.project);
    projectId = project.id;
  }

  const task = await services.taskService.create({
    title: parsed.title,
    priority: parsed.priority,
    dueDate: parsed.dueDate?.toISOString() ?? null,
    dueTime: parsed.dueTime,
    tags: parsed.tags,
    projectId,
    recurrence: parsed.recurrence,
    estimatedMinutes: parsed.estimatedMinutes,
    deadline: parsed.deadline?.toISOString() ?? null,
    isSomeday: parsed.isSomeday,
    ...(parsed.dreadLevel != null ? { dreadLevel: parsed.dreadLevel } : {}),
  });

  if (options?.json) {
    console.log(JSON.stringify(task, null, 2));
    return;
  }

  console.log(`Created: ${formatTaskRow(task, { projectName: parsed.project })}`);
}
