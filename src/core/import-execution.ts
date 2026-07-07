import { ImportedTaskInput, type ImportedTask, type ImportResult } from "./import.js";

interface ImportTaskService {
  create(input: {
    title: string;
    description?: string;
    priority: number | null;
    dueDate?: string;
    dueTime: boolean;
    projectId?: string;
    recurrence?: string;
    tags: string[];
  }): Promise<{ id: string }>;
  complete(id: string, options?: { createNextOccurrence?: boolean }): Promise<unknown>;
  delete(id: string): Promise<unknown>;
}

interface ImportProjectService {
  getByName(name: string): Promise<{ id: string } | null>;
  create(name: string): Promise<{ id: string }>;
  delete(id: string): Promise<boolean>;
}

interface ImportTagService {
  getByName(name: string): Promise<{ id: string } | null>;
  delete(id: string): Promise<boolean>;
}

export interface ImportExecutionServices {
  taskService: ImportTaskService;
  projectService: ImportProjectService;
  tagService?: ImportTagService;
}

function messageForError(err: unknown): string {
  return err instanceof Error ? err.message : "unknown error";
}

function normalizeTagName(name: string): string {
  return name.toLowerCase().trim();
}

/**
 * Execute imports with rollback safety.
 *
 * Behavior:
 * - all imported tasks are created/updated as one logical unit
 * - on the first failure, previously created tasks/projects in this run are rolled back
 * - result is either full success or failure with `imported: 0`
 */
export async function importTasksWithRollback(
  services: ImportExecutionServices,
  importedTasks: ImportedTask[],
): Promise<ImportResult> {
  const parsedImportedTasks = ImportedTaskInput.array().safeParse(importedTasks);
  if (!parsedImportedTasks.success) {
    const firstIssue = parsedImportedTasks.error.issues[0];
    const path = firstIssue?.path.length ? `${firstIssue.path.map(String).join(".")}: ` : "";
    return {
      imported: 0,
      errors: [`Import validation failed: ${path}${firstIssue?.message ?? "invalid task"}`],
    };
  }

  const createdTaskIds: string[] = [];
  const createdProjectIds: string[] = [];
  const projectIdByName = new Map<string, string>();
  const tagNamesCreatedByImport = new Set<string>();

  if (services.tagService) {
    const candidateTagNames = new Set<string>();
    for (const task of parsedImportedTasks.data) {
      for (const tagName of task.tagNames) {
        const normalized = normalizeTagName(tagName);
        if (normalized) candidateTagNames.add(normalized);
      }
    }
    for (const tagName of candidateTagNames) {
      const existing = await services.tagService.getByName(tagName);
      if (!existing) tagNamesCreatedByImport.add(tagName);
    }
  }

  try {
    for (const t of parsedImportedTasks.data) {
      let projectId: string | undefined;

      if (t.projectName) {
        const cached = projectIdByName.get(t.projectName);
        if (cached) {
          projectId = cached;
        } else {
          const existing = await services.projectService.getByName(t.projectName);
          if (existing) {
            projectId = existing.id;
          } else {
            const created = await services.projectService.create(t.projectName);
            projectId = created.id;
            createdProjectIds.push(created.id);
          }
          projectIdByName.set(t.projectName, projectId);
        }
      }

      const task = await services.taskService.create({
        title: t.title,
        description: t.description ?? undefined,
        priority: t.priority,
        dueDate: t.dueDate ?? undefined,
        dueTime: t.dueTime,
        projectId,
        recurrence: t.recurrence ?? undefined,
        tags: t.tagNames,
      });
      createdTaskIds.push(task.id);

      if (t.status === "completed") {
        await services.taskService.complete(task.id, { createNextOccurrence: false });
      }
    }

    return { imported: importedTasks.length, errors: [] };
  } catch (err) {
    const rollbackErrors: string[] = [];

    for (const taskId of createdTaskIds.reverse()) {
      try {
        await services.taskService.delete(taskId);
      } catch (rollbackErr) {
        rollbackErrors.push(`Failed to rollback task ${taskId}: ${messageForError(rollbackErr)}`);
      }
    }

    for (const projectId of createdProjectIds.reverse()) {
      try {
        await services.projectService.delete(projectId);
      } catch (rollbackErr) {
        rollbackErrors.push(
          `Failed to rollback project ${projectId}: ${messageForError(rollbackErr)}`,
        );
      }
    }

    if (services.tagService) {
      for (const tagName of Array.from(tagNamesCreatedByImport).reverse()) {
        try {
          const tag = await services.tagService.getByName(tagName);
          if (tag) await services.tagService.delete(tag.id);
        } catch (rollbackErr) {
          rollbackErrors.push(`Failed to rollback tag ${tagName}: ${messageForError(rollbackErr)}`);
        }
      }
    }

    return {
      imported: 0,
      errors: [`Import aborted and rolled back: ${messageForError(err)}`, ...rollbackErrors],
    };
  }
}
