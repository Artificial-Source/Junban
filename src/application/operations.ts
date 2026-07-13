import { z } from "zod";
import type { TaskFilter } from "../core/filters.js";
import { importTasksWithRollback } from "../core/import-execution.js";
import { ImportedTaskInput } from "../core/import.js";
import { NotFoundError, ValidationError } from "../core/errors.js";
import {
  AddTaskRelationInput,
  BulkTaskIdsInput,
  CreateProjectInput,
  CreateSectionInput,
  CreateTagInput,
  CreateTaskInput,
  CreateTemplateInput,
  InstantiateTemplateInput,
  ReorderInput,
  RestoreTaskInput,
  TaskStatus,
  UpdateProjectInput,
  UpdateSectionInput,
  UpdateTaskInput,
  UpdateTemplateInput,
  type Project,
  type Section,
  type Tag,
  type Task,
  type TaskTemplate,
} from "../core/types.js";
import type { EventBus } from "../core/event-bus.js";
import type { ProjectService } from "../core/projects.js";
import type { SectionService } from "../core/sections.js";
import type { StatsService } from "../core/stats.js";
import type { TagService } from "../core/tags.js";
import type { TaskService } from "../core/tasks.js";
import type { TemplateService } from "../core/templates.js";
import type { IStorage } from "../storage/interface.js";

export const OPERATION_ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  INVALID_JSON: 400,
  INVALID_URL_ENCODING: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  INTERNAL_ERROR: 500,
} as const;

export type OperationErrorCode = keyof typeof OPERATION_ERROR_STATUS;
export type OperationErrorStatus = (typeof OPERATION_ERROR_STATUS)[OperationErrorCode];

export interface OperationErrorEnvelope {
  error: string;
  code: OperationErrorCode;
  details?: unknown;
}

export class ApplicationOperationError extends Error {
  readonly code: OperationErrorCode;
  readonly status: OperationErrorStatus;
  readonly details?: unknown;

  constructor(code: OperationErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApplicationOperationError";
    this.code = code;
    this.status = OPERATION_ERROR_STATUS[code];
    this.details = details;
  }
}

function isNamedError(error: unknown, name: string): error is Error {
  return error instanceof Error && error.name === name;
}

export function normalizeOperationError(error: unknown): ApplicationOperationError {
  if (error instanceof ApplicationOperationError) return error;

  if (error instanceof NotFoundError || isNamedError(error, "NotFoundError")) {
    return new ApplicationOperationError("NOT_FOUND", error.message);
  }

  if (error instanceof ValidationError || isNamedError(error, "ValidationError")) {
    if (/cycle|conflict/i.test(error.message)) {
      return new ApplicationOperationError("CONFLICT", error.message);
    }
    return new ApplicationOperationError("VALIDATION_ERROR", error.message);
  }

  if (error instanceof SyntaxError || isNamedError(error, "InvalidJsonBodyError")) {
    return new ApplicationOperationError("INVALID_JSON", "Invalid JSON in request body");
  }

  if (isNamedError(error, "RequestBodyTooLargeError")) {
    return new ApplicationOperationError("PAYLOAD_TOO_LARGE", "Request body too large");
  }

  if (typeof error === "object" && error !== null && "status" in error && error.status === 413) {
    return new ApplicationOperationError("PAYLOAD_TOO_LARGE", "Request body too large");
  }

  const message = error instanceof Error ? error.message : "";
  if (/unique constraint|already exists|duplicate/i.test(message)) {
    return new ApplicationOperationError("CONFLICT", "Resource already exists");
  }

  return new ApplicationOperationError("INTERNAL_ERROR", "Internal server error");
}

export function operationErrorEnvelope(error: unknown): {
  status: OperationErrorStatus;
  body: OperationErrorEnvelope;
} {
  const normalized = normalizeOperationError(error);
  return {
    status: normalized.status,
    body: {
      error: normalized.message,
      code: normalized.code,
      ...(normalized.details === undefined ? {} : { details: normalized.details }),
    },
  };
}

function validationError(details: unknown): ApplicationOperationError {
  return new ApplicationOperationError("VALIDATION_ERROR", "Validation failed", details);
}

function parseInput<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  input: unknown,
  message = "Validation failed",
): z.output<TSchema> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ApplicationOperationError("VALIDATION_ERROR", message, parsed.error.flatten());
  }
  return parsed.data;
}

const NonEmptyId = z.string().min(1);
const TaskListInput = z.object({
  search: z.string().optional(),
  projectId: z.string().optional(),
  status: TaskStatus.optional(),
});
const ImportTasksInput = z.object({
  tasks: z.array(ImportedTaskInput).max(10_000),
});
const BulkTaskUpdateInput = z.object({
  ids: BulkTaskIdsInput.shape.ids,
  changes: UpdateTaskInput,
});
const DateOnly = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Expected YYYY-MM-DD date");
const DailyStatsInput = z
  .object({ startDate: DateOnly, endDate: DateOnly })
  .refine(({ startDate, endDate }) => startDate <= endDate, {
    message: "startDate must be on or before endDate",
    path: ["endDate"],
  });

/** Decode one raw URL path segment without allowing malformed percent escapes. */
export function decodeOperationId(rawId: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawId);
  } catch {
    throw new ApplicationOperationError("INVALID_URL_ENCODING", "Invalid URL encoding");
  }
  return parseInput(NonEmptyId, decoded);
}

/** Read and decode a path segment by its offset from the end of a request URL. */
export function operationIdFromUrl(url: string, offsetFromEnd = 0): string {
  const pathname = new URL(url, "http://localhost").pathname;
  const segments = pathname.split("/").filter(Boolean);
  const rawId = segments.at(-(offsetFromEnd + 1));
  if (!rawId) throw validationError({ fieldErrors: { id: ["Required"] }, formErrors: [] });
  return decodeOperationId(rawId);
}

export function validateOperationId(id: string): string {
  return parseInput(NonEmptyId, id);
}

export interface ApplicationOperationServices {
  taskService: TaskService;
  projectService: ProjectService;
  tagService: TagService;
  templateService: TemplateService;
  sectionService: SectionService;
  statsService: StatsService;
  eventBus: EventBus;
  storage: IStorage;
}

export interface ApplicationOperationOptions {
  /** Called once after a successful mutation and before success is exposed to its adapter. */
  postCommit?: () => Promise<void>;
}

export interface ApplicationOperations {
  tasks: {
    list(input?: unknown): Promise<Task[]>;
    create(input: unknown): Promise<Task>;
    get(id: string): Promise<Task>;
    update(id: string, input: unknown): Promise<Task>;
    delete(id: string): Promise<void>;
    complete(id: string): Promise<Task>;
    uncomplete(id: string): Promise<Task>;
    indent(id: string): Promise<Task>;
    outdent(id: string): Promise<Task>;
    children(id: string): Promise<Task[]>;
    tree(): Promise<Task[]>;
    dueReminders(): Promise<Task[]>;
    restore(input: unknown): Promise<Task>;
    bulkComplete(input: unknown): Promise<Task[]>;
    bulkDelete(input: unknown): Promise<void>;
    bulkUpdate(input: unknown): Promise<Task[]>;
    reorder(input: unknown): Promise<void>;
    import(input: unknown): Promise<Awaited<ReturnType<typeof importTasksWithRollback>>>;
    listRelations(): Promise<Awaited<ReturnType<TaskService["listAllRelations"]>>>;
    getRelations(id: string): Promise<{ blocks: Task[]; blockedBy: Task[] }>;
    addRelation(id: string, input: unknown): Promise<void>;
    removeRelation(id: string, relatedId: string): Promise<void>;
  };
  projects: {
    list(): Promise<Project[]>;
    create(input: unknown): Promise<Project>;
    update(id: string, input: unknown): Promise<Project>;
    delete(id: string): Promise<void>;
  };
  tags: {
    list(): Promise<Tag[]>;
    create(input: unknown): Promise<Tag>;
    delete(id: string): Promise<void>;
  };
  sections: {
    list(input: unknown): Promise<Section[]>;
    create(input: unknown): Promise<Section>;
    update(id: string, input: unknown): Promise<Section>;
    delete(id: string): Promise<void>;
    reorder(input: unknown): Promise<void>;
  };
  templates: {
    list(): Promise<TaskTemplate[]>;
    create(input: unknown): Promise<TaskTemplate>;
    update(id: string, input: unknown): Promise<TaskTemplate>;
    delete(id: string): Promise<void>;
    instantiate(id: string, input: unknown): Promise<Task>;
  };
  stats: {
    daily(input: unknown): Promise<Awaited<ReturnType<StatsService["getStats"]>>>;
    today(): Promise<Awaited<ReturnType<StatsService["getToday"]>>>;
  };
}

export function createApplicationOperations(
  services: ApplicationOperationServices,
  options: ApplicationOperationOptions = {},
): ApplicationOperations {
  const execute = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      throw normalizeOperationError(error);
    }
  };

  const mutate = async <T>(operation: () => Promise<T>): Promise<T> =>
    execute(async () => {
      const result = await operation();
      await options.postCommit?.();
      return result;
    });

  const id = (value: string): string => validateOperationId(value);

  return {
    tasks: {
      list: (input = {}) =>
        execute(() => {
          const parsed = parseInput(TaskListInput, input);
          const filter = Object.keys(parsed).length > 0 ? (parsed as TaskFilter) : undefined;
          return services.taskService.list(filter);
        }),
      create: (input) =>
        mutate(() => services.taskService.create(parseInput(CreateTaskInput, input))),
      get: (taskId) =>
        execute(async () => {
          const task = await services.taskService.get(id(taskId));
          if (!task) throw new NotFoundError("Task", taskId);
          return task;
        }),
      update: (taskId, input) =>
        mutate(() => services.taskService.update(id(taskId), parseInput(UpdateTaskInput, input))),
      delete: (taskId) =>
        mutate(async () => {
          await services.taskService.delete(id(taskId));
        }),
      complete: (taskId) => mutate(() => services.taskService.complete(id(taskId))),
      uncomplete: (taskId) => mutate(() => services.taskService.uncomplete(id(taskId))),
      indent: (taskId) => mutate(() => services.taskService.indent(id(taskId))),
      outdent: (taskId) => mutate(() => services.taskService.outdent(id(taskId))),
      children: (taskId) => execute(() => services.taskService.getChildren(id(taskId))),
      tree: () => execute(() => services.taskService.listTree()),
      dueReminders: () => execute(() => services.taskService.getDueReminders()),
      restore: (input) =>
        mutate(async () => {
          const task = parseInput(RestoreTaskInput, input);
          if (await services.taskService.get(task.id)) {
            throw new ApplicationOperationError("CONFLICT", `Task already exists: ${task.id}`);
          }
          return services.taskService.restoreTask(task);
        }),
      bulkComplete: (input) =>
        mutate(() => {
          const { ids } = parseInput(BulkTaskIdsInput, input, "Invalid task IDs");
          return services.taskService.completeMany(ids);
        }),
      bulkDelete: (input) =>
        mutate(async () => {
          const { ids } = parseInput(BulkTaskIdsInput, input, "Invalid task IDs");
          await services.taskService.deleteMany(ids);
        }),
      bulkUpdate: (input) =>
        mutate(() => {
          const parsed = parseInput(BulkTaskUpdateInput, input);
          return services.taskService.updateMany(parsed.ids, parsed.changes);
        }),
      reorder: (input) =>
        mutate(async () => {
          const { orderedIds } = parseInput(ReorderInput, input, "Invalid reorder payload");
          await services.taskService.reorder(orderedIds);
        }),
      import: (input) =>
        mutate(() => {
          if (
            typeof input !== "object" ||
            input === null ||
            !("tasks" in input) ||
            !Array.isArray(input.tasks)
          ) {
            throw new ApplicationOperationError("VALIDATION_ERROR", "tasks must be an array");
          }
          const { tasks } = parseInput(ImportTasksInput, input);
          return importTasksWithRollback(
            { storage: services.storage, eventBus: services.eventBus },
            tasks,
          );
        }),
      listRelations: () => execute(() => services.taskService.listAllRelations()),
      getRelations: (taskId) =>
        execute(async () => {
          const resolvedId = id(taskId);
          if (!(await services.taskService.get(resolvedId))) {
            throw new NotFoundError("Task", resolvedId);
          }
          const relations = await services.taskService.getRelations(resolvedId);
          const blocks = (
            await Promise.all(relations.blocks.map((item) => services.taskService.get(item)))
          ).filter((task): task is Task => task !== null);
          const blockedBy = (
            await Promise.all(relations.blockedBy.map((item) => services.taskService.get(item)))
          ).filter((task): task is Task => task !== null);
          return { blocks, blockedBy };
        }),
      addRelation: (taskId, input) =>
        mutate(async () => {
          const parsed = parseInput(AddTaskRelationInput, input, "Invalid relation payload");
          await services.taskService.addRelation(id(taskId), parsed.relatedTaskId, parsed.type);
        }),
      removeRelation: (taskId, relatedId) =>
        mutate(async () => {
          await services.taskService.removeRelation(id(taskId), id(relatedId));
        }),
    },
    projects: {
      list: () => execute(() => services.projectService.list()),
      create: (input) =>
        mutate(async () => {
          const parsed = parseInput(CreateProjectInput, input);
          const project = await services.projectService.create(parsed.name, {
            color: parsed.color || undefined,
            parentId: parsed.parentId || null,
            isFavorite: parsed.isFavorite,
            viewStyle: parsed.viewStyle,
          });
          if (!parsed.icon) return project;
          return (
            (await services.projectService.update(project.id, { icon: parsed.icon })) ?? project
          );
        }),
      update: (projectId, input) =>
        mutate(async () => {
          const resolvedId = id(projectId);
          const project = await services.projectService.update(
            resolvedId,
            parseInput(UpdateProjectInput, input),
          );
          if (!project) throw new NotFoundError("Project", resolvedId);
          return project;
        }),
      delete: (projectId) =>
        mutate(async () => {
          await services.projectService.delete(id(projectId));
        }),
    },
    tags: {
      list: () => execute(() => services.tagService.list()),
      create: (input) =>
        mutate(() => {
          const parsed = parseInput(CreateTagInput, input);
          return services.tagService.create(parsed.name, parsed.color);
        }),
      delete: (tagId) =>
        mutate(async () => {
          await services.tagService.delete(id(tagId));
        }),
    },
    sections: {
      list: (input) =>
        execute(() => {
          const projectId = parseInput(z.object({ projectId: NonEmptyId }), input).projectId;
          return services.sectionService.list(projectId);
        }),
      create: (input) =>
        mutate(() => services.sectionService.create(parseInput(CreateSectionInput, input))),
      update: (sectionId, input) =>
        mutate(() =>
          services.sectionService.update(id(sectionId), parseInput(UpdateSectionInput, input)),
        ),
      delete: (sectionId) =>
        mutate(async () => {
          await services.sectionService.delete(id(sectionId));
        }),
      reorder: (input) =>
        mutate(async () => {
          const { orderedIds } = parseInput(ReorderInput, input);
          await services.sectionService.reorder(orderedIds);
        }),
    },
    templates: {
      list: () => execute(() => services.templateService.list()),
      create: (input) =>
        mutate(() => services.templateService.create(parseInput(CreateTemplateInput, input))),
      update: (templateId, input) =>
        mutate(() =>
          services.templateService.update(id(templateId), parseInput(UpdateTemplateInput, input)),
        ),
      delete: (templateId) =>
        mutate(async () => {
          await services.templateService.delete(id(templateId));
        }),
      instantiate: (templateId, input) =>
        mutate(async () => {
          const parsed = parseInput(InstantiateTemplateInput, input);
          return await services.templateService.instantiate(id(templateId), parsed.variables);
        }),
    },
    stats: {
      daily: (input) =>
        execute(() => {
          const parsed = parseInput(DailyStatsInput, input);
          return services.statsService.getStats(parsed.startDate, parsed.endDate);
        }),
      today: () => mutate(() => services.statsService.getToday()),
    },
  };
}
