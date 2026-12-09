import type { PatchTaskRequest, TaskDto } from "../api/client";

export interface TaskDraft {
  title: string;
  description: string;
  priority: number | null;
  due_date: string;
  due_time: TaskDto["due_time"];
  deadline: string;
  someday: boolean;
  estimated_minutes: string;
  actual_minutes: string;
  dread: number | null;
  project_id: string;
  section_id: string;
  parent_id: string;
  tag_ids: string[];
  recurrence_rule: string;
}

export function localDateTimeInputFromInstant(value: string | null | undefined): string {
  if (!value) return "";
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}T${pad(instant.getHours())}:${pad(instant.getMinutes())}`;
}

export function draftFromTask(task: TaskDto): TaskDraft {
  return {
    title: task.title,
    description: task.description,
    priority: task.priority ?? null,
    due_date: task.due_date ?? "",
    due_time: task.due_time ?? null,
    deadline: task.deadline ?? "",
    someday: task.someday,
    estimated_minutes:
      task.estimated_minutes !== null && task.estimated_minutes !== undefined
        ? String(task.estimated_minutes)
        : "",
    actual_minutes:
      task.actual_minutes !== null && task.actual_minutes !== undefined
        ? String(task.actual_minutes)
        : "",
    dread: task.dread ?? null,
    project_id: task.project_id ?? "",
    section_id: task.section_id ?? "",
    parent_id: task.parent_id ?? "",
    tag_ids: [...task.tag_ids],
    recurrence_rule: task.recurrence_rule ?? "",
  };
}

function parseOptionalInt(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Build a sparse PATCH from draft vs committed task. Returns null when unchanged. */
export function buildTaskPatch(task: TaskDto, draft: TaskDraft): PatchTaskRequest | null {
  const patch: PatchTaskRequest = {};
  const trimmedTitle = draft.title.trim();
  if (trimmedTitle !== task.title) patch.title = trimmedTitle;

  if (draft.description !== task.description) patch.description = draft.description;

  const nextPriority = draft.priority;
  if (nextPriority !== (task.priority ?? null)) patch.priority = nextPriority;

  const nextDue = draft.due_date.trim() || null;
  if (nextDue !== (task.due_date ?? null)) {
    patch.due_date = nextDue;
    if (!nextDue && task.due_time) patch.due_time = null;
  }

  if (draft.deadline !== (task.deadline ?? "")) patch.deadline = draft.deadline || null;

  if (draft.someday !== task.someday) patch.someday = draft.someday;

  const nextEstimate = parseOptionalInt(draft.estimated_minutes);
  if (nextEstimate !== (task.estimated_minutes ?? null)) patch.estimated_minutes = nextEstimate;

  const nextActual = parseOptionalInt(draft.actual_minutes);
  if (nextActual !== (task.actual_minutes ?? null)) patch.actual_minutes = nextActual;

  if (draft.dread !== (task.dread ?? null)) patch.dread = draft.dread;

  const nextProject = draft.project_id || null;
  if (nextProject !== (task.project_id ?? null)) patch.project_id = nextProject;

  const nextSection = draft.section_id || null;
  if (nextSection !== (task.section_id ?? null)) patch.section_id = nextSection;

  const nextParent = draft.parent_id || null;
  if (nextParent !== (task.parent_id ?? null)) patch.parent_id = nextParent;

  const prevTags = task.tag_ids;
  const tagsChanged =
    draft.tag_ids.length !== prevTags.length ||
    draft.tag_ids.some((id, index) => id !== prevTags[index]);
  if (tagsChanged) patch.tag_ids = draft.tag_ids;

  const nextRecurrence = draft.recurrence_rule.trim() || null;
  if (nextRecurrence !== (task.recurrence_rule ?? null)) patch.recurrence_rule = nextRecurrence;

  return Object.keys(patch).length > 0 ? patch : null;
}

function sameField(left: TaskDraft[keyof TaskDraft], right: TaskDraft[keyof TaskDraft]): boolean {
  return Array.isArray(left) && Array.isArray(right)
    ? left.length === right.length && left.every((tag, index) => tag === right[index])
    : left === right;
}

export function sameTaskDraft(left: TaskDraft, right: TaskDraft): boolean {
  return (
    left === right ||
    (Object.keys(left) as (keyof TaskDraft)[]).every(
      (key) => key === "due_time" || sameField(left[key], right[key]),
    )
  );
}

/** Keep each locally changed field attached to the server value it was edited from. */
export function mergeTaskDraft(base: TaskDraft, local: TaskDraft, latest: TaskDraft) {
  const nextDraft = { ...latest };
  const nextBase = { ...latest };
  type EditableField = Exclude<keyof TaskDraft, "due_time">;
  const conflicts: EditableField[] = [];
  const merge = <K extends EditableField>(key: K) => {
    if (sameField(base[key], local[key]) || sameField(local[key], latest[key])) return;
    nextDraft[key] = local[key];
    nextBase[key] = base[key];

    // Clearing the date also clears its time, which the panel does not edit directly.
    let clearsChangedTime = false;
    if (key === "due_date") {
      nextBase.due_time = base.due_time;
      clearsChangedTime =
        !local.due_date &&
        (base.due_time?.time !== latest.due_time?.time ||
          base.due_time?.time_zone !== latest.due_time?.time_zone);
    }
    if (!sameField(base[key], latest[key]) || clearsChangedTime) conflicts.push(key);
  };
  for (const key of Object.keys(base) as (keyof TaskDraft)[]) {
    if (key !== "due_time") merge(key);
  }
  return { draft: nextDraft, base: nextBase, conflicts };
}
