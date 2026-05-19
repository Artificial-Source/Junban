import type { AppServices } from "../../bootstrap.js";
import type { UpdateTaskInput } from "../../core/types.js";
import { NotFoundError, ValidationError } from "../../core/errors.js";
import {
  parseDateOption,
  parseEstimateOption,
  parsePriorityOption,
  parseRecurrenceOption,
  parseTagsOption,
} from "../options.js";

interface EditOptions {
  title?: string;
  priority?: string;
  due?: string;
  clearDue?: boolean;
  description?: string;
  project?: string;
  clearProject?: boolean;
  tags?: string | string[];
  clearTags?: boolean;
  deadline?: string;
  clearDeadline?: boolean;
  estimate?: string;
  clearEstimate?: boolean;
  recurrence?: string;
  clearRecurrence?: boolean;
  someday?: boolean;
  json?: boolean;
}

export async function editTask(id: string, options: EditOptions, services: AppServices) {
  const updates: UpdateTaskInput = {};

  validateConflicts(options);

  if (options.title !== undefined) {
    const title = options.title.trim();
    if (!title) throw new ValidationError("Title must not be empty.");
    updates.title = title;
  }
  if (options.priority !== undefined) {
    updates.priority = parsePriorityOption(options.priority);
  }
  if (options.description !== undefined) updates.description = options.description;

  if (options.due !== undefined) {
    const parsed = parseDateOption(options.due, "due date");
    updates.dueDate = parsed.date.toISOString();
    updates.dueTime = parsed.hasTime;
  }
  if (options.clearDue) {
    updates.dueDate = null;
    updates.dueTime = false;
  }

  if (options.project !== undefined) {
    const projectName = options.project.trim();
    if (!projectName) throw new ValidationError("Project name must not be empty.");
    const project = await services.projectService.getOrCreate(projectName);
    updates.projectId = project.id;
    updates.sectionId = null;
  }
  if (options.clearProject) {
    updates.projectId = null;
    updates.sectionId = null;
  }

  if (options.tags !== undefined) {
    updates.tags = parseTagsOption(options.tags);
  }
  if (options.clearTags) {
    updates.tags = [];
  }

  if (options.deadline !== undefined) {
    updates.deadline = parseDateOption(options.deadline, "deadline").date.toISOString();
  }
  if (options.clearDeadline) {
    updates.deadline = null;
  }

  if (options.estimate !== undefined) {
    updates.estimatedMinutes = parseEstimateOption(options.estimate);
  }
  if (options.clearEstimate) {
    updates.estimatedMinutes = null;
  }

  if (options.recurrence !== undefined) {
    updates.recurrence = parseRecurrenceOption(options.recurrence);
  }
  if (options.clearRecurrence) {
    updates.recurrence = null;
  }

  if (options.someday !== undefined) {
    updates.isSomeday = options.someday;
  }

  if (Object.keys(updates).length === 0) {
    throw new ValidationError(
      "No updates provided. Use --title, --priority, --due, --description, --project, --tags, --deadline, --estimate, --recurrence, or --someday.",
    );
  }

  try {
    const task = await services.taskService.update(id, updates);

    if (options.json) {
      console.log(JSON.stringify(task, null, 2));
    } else {
      console.log(`Updated: ${task.title} [${task.id.slice(0, 8)}]`);
    }
  } catch (err) {
    if (err instanceof NotFoundError) {
      throw new NotFoundError("Task", id);
    }
    throw err;
  }
}

function validateConflicts(options: EditOptions): void {
  const conflicts = [
    [options.due !== undefined && options.clearDue, "Use either --due or --clear-due, not both."],
    [
      options.project !== undefined && options.clearProject,
      "Use either --project or --clear-project, not both.",
    ],
    [
      options.tags !== undefined && options.clearTags,
      "Use either --tags or --clear-tags, not both.",
    ],
    [
      options.deadline !== undefined && options.clearDeadline,
      "Use either --deadline or --clear-deadline, not both.",
    ],
    [
      options.estimate !== undefined && options.clearEstimate,
      "Use either --estimate or --clear-estimate, not both.",
    ],
    [
      options.recurrence !== undefined && options.clearRecurrence,
      "Use either --recurrence or --clear-recurrence, not both.",
    ],
  ] as const;

  for (const [condition, message] of conflicts) {
    if (condition) throw new ValidationError(message);
  }
}
