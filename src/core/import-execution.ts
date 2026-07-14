import { ImportedTaskInput, type ImportedTask, type ImportResult } from "./import.js";
import type { EventBus } from "./event-bus.js";
import type { Task } from "./types.js";
import type { IStorage, ProjectRow, TagRow, TaskRow } from "../storage/interface.js";
import { isMarkdownCapacityStorage } from "../storage/markdown/capacity.js";
import { ConflictError, MARKDOWN_VAULT_CAPACITY_ERROR_CODE } from "./errors.js";
import { generateId } from "../utils/ids.js";

export interface ImportExecutionServices {
  storage: IStorage;
  eventBus?: EventBus;
}

export interface ImportRetryIdentity {
  identity: string;
  fingerprint: string;
}

function messageForError(err: unknown): string {
  return err instanceof Error ? err.message : "unknown error";
}

function normalizeTagName(name: string): string {
  return name.toLowerCase().trim();
}

function importedPublicTask(row: TaskRow, tags: TagRow[]): Task {
  const {
    creationIdentity: _creationIdentity,
    creationFingerprint: _creationFingerprint,
    ...publicRow
  } = row;
  return { ...publicRow, tags };
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function isMarkdownCapacityError(error: unknown): boolean {
  return hasErrorCode(error, MARKDOWN_VAULT_CAPACITY_ERROR_CODE);
}

/** Conservative recognized-file growth for one all-new task import. */
function projectedImportFileGrowth(storage: IStorage, importedTasks: ImportedTask[]): number {
  const existingProjectNames = new Set(storage.listProjects().map((project) => project.name));
  const newProjectNames = new Set(
    importedTasks
      .map((task) => task.projectName)
      .filter(
        (name): name is string =>
          typeof name === "string" && name.length > 0 && !existingProjectNames.has(name),
      ),
  );
  const existingTagNames = new Set(storage.listTags().map((tag) => normalizeTagName(tag.name)));
  const createsFirstTagFile = importedTasks.some((task) =>
    task.tagNames.some((name) => {
      const normalized = normalizeTagName(name);
      return normalized.length > 0 && !existingTagNames.has(normalized);
    }),
  );
  const tagAggregateExists =
    isMarkdownCapacityStorage(storage) && storage.hasRecognizedFileKind?.("tags") === true;

  return (
    importedTasks.length +
    newProjectNames.size +
    (createsFirstTagFile && existingTagNames.size === 0 && !tagAggregateExists ? 1 : 0)
  );
}

/**
 * Execute an import as one storage transaction.
 *
 * IDs are allocated inside the transaction and events are buffered until commit.
 * A failure therefore leaves no imported tasks/projects/tags and exposes no
 * successful task event. Retrying a failed import starts from the same state.
 */
export async function importTasksWithRollback(
  services: ImportExecutionServices,
  importedTasks: ImportedTask[],
  retryIdentity?: ImportRetryIdentity,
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

  const events: Array<{ type: "create" | "complete"; task: Task }> = [];
  let replayed = false;
  try {
    services.storage.runInTransaction(() => {
      if (retryIdentity && parsedImportedTasks.data.length > 0) {
        const existing = parsedImportedTasks.data.map(
          (_, index) =>
            services.storage.getTaskByCreationIdentity(
              `${retryIdentity.identity}\u0000${index}`,
            )[0],
        );
        const existingCount = existing.filter(Boolean).length;
        if (existingCount > 0) {
          if (
            existingCount !== existing.length ||
            existing.some((task) => task?.creationFingerprint !== retryIdentity.fingerprint)
          ) {
            throw new ConflictError(
              "Import identity was reused with a different or incomplete payload",
            );
          }
          replayed = true;
          return;
        }
      }

      if (isMarkdownCapacityStorage(services.storage)) {
        services.storage.preflightRecognizedFileCapacity(
          projectedImportFileGrowth(services.storage, parsedImportedTasks.data),
        );
      }

      const projectIdByName = new Map<string, string>();
      const tagByName = new Map<string, TagRow>();

      for (const [importIndex, imported] of parsedImportedTasks.data.entries()) {
        let projectId: string | null = null;
        if (imported.projectName) {
          projectId = projectIdByName.get(imported.projectName) ?? null;
          if (!projectId) {
            const existing = services.storage.getProjectByName(imported.projectName)[0];
            if (existing) {
              projectId = existing.id;
            } else {
              const project: ProjectRow = {
                id: generateId(),
                name: imported.projectName,
                color: "#3b82f6",
                icon: null,
                parentId: null,
                isFavorite: false,
                viewStyle: "list",
                sortOrder: 0,
                archived: false,
                createdAt: new Date().toISOString(),
              };
              services.storage.insertProject(project);
              projectId = project.id;
            }
            projectIdByName.set(imported.projectName, projectId);
          }
        }

        const tags: TagRow[] = [];
        const seenTagNames = new Set<string>();
        for (const rawName of imported.tagNames) {
          const name = normalizeTagName(rawName);
          if (!name || seenTagNames.has(name)) continue;
          seenTagNames.add(name);

          let tag = tagByName.get(name) ?? services.storage.getTagByName(name)[0];
          if (!tag) {
            tag = { id: generateId(), name, color: "#6b7280" };
            services.storage.insertTag(tag);
          }
          tagByName.set(name, tag);
          tags.push(tag);
        }

        const now = new Date().toISOString();
        const row: TaskRow = {
          id: generateId(),
          title: imported.title,
          description: imported.description,
          status: "pending",
          priority: imported.priority,
          dueDate: imported.dueDate,
          dueTime: imported.dueTime,
          completedAt: null,
          projectId,
          recurrence: imported.recurrence,
          recurrenceSourceId: null,
          creationIdentity: retryIdentity ? `${retryIdentity.identity}\u0000${importIndex}` : null,
          creationFingerprint: retryIdentity?.fingerprint ?? null,
          parentId: null,
          remindAt: null,
          estimatedMinutes: null,
          actualMinutes: null,
          deadline: null,
          isSomeday: false,
          sectionId: null,
          dreadLevel: null,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        };
        services.storage.insertTask(row);
        for (const tag of tags) services.storage.insertTaskTag(row.id, tag.id);

        events.push({ type: "create", task: importedPublicTask(row, tags) });
        if (imported.status === "completed") {
          const completedAt = new Date().toISOString();
          services.storage.updateTask(row.id, {
            status: "completed",
            completedAt,
            updatedAt: completedAt,
          });
          events.push({
            type: "complete",
            task: {
              ...importedPublicTask(row, tags),
              status: "completed",
              completedAt,
              updatedAt: completedAt,
            },
          });
        }
      }
    });
  } catch (err) {
    // Stable structural recognition survives Vite SSR/separate module instances.
    // The API adapter then maps this code through the canonical 409 envelope.
    if (isMarkdownCapacityError(err) || hasErrorCode(err, "CONFLICT")) throw err;
    return {
      imported: 0,
      errors: [`Import aborted and rolled back: ${messageForError(err)}`],
    };
  }

  if (!replayed) {
    for (const event of events) {
      services.eventBus?.emit(
        event.type === "create" ? "task:create" : "task:complete",
        event.task,
      );
    }
  }
  return { imported: parsedImportedTasks.data.length, errors: [] };
}
