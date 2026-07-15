import { z } from "zod";
import { normalizeReminderTimestamp } from "../storage/interface.js";

export const TaskStatus = z.enum(["pending", "completed", "cancelled"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const Priority = z.number().int().min(1).max(4).nullable();
export type Priority = z.infer<typeof Priority>;

/** Product limits shared by HTTP, Vite, direct, plugin, CLI, and import paths. */
export const TASK_TAG_MAX_COUNT = 100;
export const TAG_NAME_MAX_LENGTH = 100;
export const BULK_TASK_MAX_COUNT = 500;

export const TaskTagNameInput = z.string().trim().min(1).max(TAG_NAME_MAX_LENGTH);
const TaskTagNamesInput = z.array(TaskTagNameInput).max(TASK_TAG_MAX_COUNT);

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateOnly(value: string): boolean {
  if (!DATE_ONLY_RE.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

const DueDateString = z
  .string()
  .refine(
    (value) => isValidDateOnly(value) || z.string().datetime().safeParse(value).success,
    "Expected ISO datetime or YYYY-MM-DD date",
  );

const ReminderDateTime = z
  .string()
  .datetime({ offset: true })
  .transform((value) => normalizeReminderTimestamp(value));

const TaskInputFields = {
  title: z.string().min(1).max(500),
  description: z.string().max(10000).nullable().optional(),
  priority: Priority.optional(),
  dueDate: DueDateString.nullable().optional(),
  dueTime: z.boolean().optional(),
  projectId: z.string().nullable().optional(),
  recurrence: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  remindAt: ReminderDateTime.nullable().optional(),
  tags: TaskTagNamesInput.optional(),
  estimatedMinutes: z.number().int().min(1).nullable().optional(),
  actualMinutes: z.number().int().min(0).nullable().optional(),
  deadline: z.string().datetime().nullable().optional(),
  isSomeday: z.boolean().optional(),
  sectionId: z.string().nullable().optional(),
  dreadLevel: z.number().int().min(1).max(5).nullable().optional(),
} satisfies z.ZodRawShape;

export const CreateTaskInput = z.object({
  ...TaskInputFields,
  dueTime: z.boolean().optional().default(false),
  tags: TaskTagNamesInput.optional().default([]),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInput>;

export const UpdateTaskInput = z.object(TaskInputFields).partial().extend({
  status: TaskStatus.optional(),
  completedAt: z.string().datetime().nullable().optional(),
});
export type UpdateTaskInput = z.infer<typeof UpdateTaskInput>;

export interface Task {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: number | null;
  dueDate: string | null;
  dueTime: boolean;
  completedAt: string | null;
  projectId: string | null;
  recurrence: string | null;
  /** Internal lineage identity for an automatically generated occurrence. */
  recurrenceSourceId?: string | null;
  parentId: string | null;
  remindAt: string | null;
  estimatedMinutes: number | null;
  actualMinutes: number | null;
  deadline: string | null;
  isSomeday: boolean;
  sectionId: string | null;
  dreadLevel: number | null;
  tags: Tag[];
  children?: Task[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export const RestoreTaskInput = z.object({
  id: z.string(),
  title: z.string().min(1).max(500),
  description: z.string().nullable(),
  status: TaskStatus,
  priority: Priority,
  dueDate: DueDateString.nullable(),
  dueTime: z.boolean(),
  completedAt: z.string().datetime().nullable(),
  projectId: z.string().nullable(),
  recurrence: z.string().nullable(),
  recurrenceSourceId: z.string().nullable().optional(),
  parentId: z.string().nullable(),
  remindAt: ReminderDateTime.nullable(),
  estimatedMinutes: z.number().int().min(1).nullable(),
  actualMinutes: z.number().int().min(0).nullable(),
  deadline: z.string().datetime().nullable(),
  isSomeday: z.boolean(),
  sectionId: z.string().nullable(),
  dreadLevel: z.number().int().min(1).max(5).nullable(),
  tags: z
    .array(
      z.object({
        id: z.string(),
        name: TaskTagNameInput,
        color: z.string(),
      }),
    )
    .max(TASK_TAG_MAX_COUNT),
  sortOrder: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RestoreTaskInput = z.infer<typeof RestoreTaskInput>;

/**
 * Defensive cardinality for legacy-compatible task snapshots retained inside
 * bounded mutation receipts. Exact request/result byte limits remain tighter.
 */
export const PERSISTED_RECEIPT_TASK_TAG_MAX_COUNT = 500_000;

/** Persisted tags may predate current new-input name and per-task count limits. */
export const PersistedReceiptTagSnapshotInput = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
});

/**
 * Receipt-only task schema. New create/update/restore inputs remain on the
 * strict product tag limits above; exact receipts must preserve legacy rows.
 */
export const PersistedReceiptTaskSnapshotInput = RestoreTaskInput.omit({ tags: true }).extend({
  tags: z.array(PersistedReceiptTagSnapshotInput).max(PERSISTED_RECEIPT_TASK_TAG_MAX_COUNT),
});

export interface Project {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  parentId: string | null;
  isFavorite: boolean;
  viewStyle: "list" | "board" | "calendar";
  sortOrder: number;
  archived: boolean;
  createdAt: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

const ProjectInputFields = {
  name: z.string().min(1).max(200),
  color: z.string().max(50).optional(),
  icon: z.string().max(100).nullable().optional(),
  parentId: z.string().nullable().optional(),
  isFavorite: z.boolean().optional(),
  viewStyle: z.enum(["list", "board", "calendar"]).optional(),
} satisfies z.ZodRawShape;

export const CreateProjectInput = z.object({
  ...ProjectInputFields,
  isFavorite: z.boolean().optional().default(false),
  viewStyle: z.enum(["list", "board", "calendar"]).optional().default("list"),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

export const UpdateProjectInput = z
  .object({
    ...ProjectInputFields,
    archived: z.boolean().optional(),
  })
  .partial();
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

export const CreateTagInput = z.object({
  name: TaskTagNameInput,
  color: z.string().max(50).optional(),
});
export type CreateTagInput = z.infer<typeof CreateTagInput>;

const TemplateInputFields = {
  name: z.string().min(1).max(200),
  title: z.string().min(1).max(500),
  description: z.string().max(10000).nullable().optional(),
  priority: Priority.optional(),
  tags: TaskTagNamesInput.optional(),
  projectId: z.string().nullable().optional(),
  recurrence: z.string().nullable().optional(),
} satisfies z.ZodRawShape;

export const CreateTemplateInput = z.object({
  ...TemplateInputFields,
  tags: TaskTagNamesInput.optional().default([]),
});
export type CreateTemplateInput = z.infer<typeof CreateTemplateInput>;

export const UpdateTemplateInput = z.object(TemplateInputFields).partial();
export type UpdateTemplateInput = z.infer<typeof UpdateTemplateInput>;

export interface TaskTemplate {
  id: string;
  name: string;
  title: string;
  description: string | null;
  priority: number | null;
  tags: string[];
  projectId: string | null;
  recurrence: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface Section {
  id: string;
  projectId: string;
  name: string;
  sortOrder: number;
  isCollapsed: boolean;
  createdAt: string;
}

export const CreateSectionInput = z.object({
  projectId: z.string().min(1),
  name: z.string().min(1).max(200),
});
export type CreateSectionInput = z.infer<typeof CreateSectionInput>;

export const UpdateSectionInput = z.object({
  name: z.string().min(1).max(200).optional(),
  isCollapsed: z.boolean().optional(),
});
export type UpdateSectionInput = z.infer<typeof UpdateSectionInput>;

export const ReorderInput = z.object({
  orderedIds: z.array(z.string().min(1)).max(500),
});
export type ReorderInput = z.infer<typeof ReorderInput>;

const UniqueBulkTaskIdsInput = z
  .array(z.string().min(1))
  .max(BULK_TASK_MAX_COUNT)
  .superRefine((ids, context) => {
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Task IDs must be unique",
      });
    }
  });

export const BulkTaskIdsInput = z.object({
  ids: UniqueBulkTaskIdsInput,
});
export type BulkTaskIdsInput = z.infer<typeof BulkTaskIdsInput>;

export const AddTaskRelationInput = z.object({
  relatedTaskId: z.string().min(1),
  type: z.literal("blocks").optional().default("blocks"),
});
export type AddTaskRelationInput = z.infer<typeof AddTaskRelationInput>;

export const CommentContentInput = z.object({
  content: z.string().min(1).max(10000),
});
export type CommentContentInput = z.infer<typeof CommentContentInput>;

export const InstantiateTemplateInput = z.object({
  variables: z.record(z.string(), z.string()).optional(),
});
export type InstantiateTemplateInput = z.infer<typeof InstantiateTemplateInput>;

export interface TaskComment {
  id: string;
  taskId: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskActivity {
  id: string;
  taskId: string;
  action: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
}

export interface TaskRelation {
  taskId: string;
  relatedTaskId: string;
  type: "blocks";
}

export interface DailyStat {
  id: string;
  date: string;
  tasksCompleted: number;
  tasksCreated: number;
  minutesTracked: number;
  streak: number;
  createdAt: string;
}
