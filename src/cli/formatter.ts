import type { ParsedTask } from "../parser/task-parser.js";
import type { Task } from "../core/types.js";

interface TaskFormattingContext {
  projectName?: string | null;
}

function formatDate(value: string | Date, includeTime = false): string {
  const date = value instanceof Date ? value : new Date(value);
  return includeTime ? date.toLocaleString() : date.toLocaleDateString();
}

function formatMinutes(minutes: number): string {
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes > 60) {
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return `${hours}h${remainder}m`;
  }
  return `${minutes}m`;
}

/** Format a parsed task for terminal output. */
export function formatTaskSummary(task: ParsedTask): string {
  const parts = [task.title];

  if (task.dueDate) {
    const dateStr = task.dueTime
      ? task.dueDate.toLocaleString()
      : task.dueDate.toLocaleDateString();
    parts.push(`(due ${dateStr})`);
  }

  if (task.priority) {
    parts.push(`P${task.priority}`);
  }

  if (task.tags.length > 0) {
    parts.push(task.tags.map((t) => `#${t}`).join(" "));
  }

  if (task.project) {
    parts.push(`+${task.project}`);
  }

  if (task.recurrence) {
    parts.push(task.recurrence);
  }

  if (task.estimatedMinutes) {
    parts.push(`~${formatMinutes(task.estimatedMinutes)}`);
  }

  if (task.deadline) {
    parts.push(`deadline ${formatDate(task.deadline)}`);
  }

  if (task.isSomeday) {
    parts.push("someday");
  }

  if (task.dreadLevel) {
    parts.push(`dread ${task.dreadLevel}`);
  }

  return parts.join(" ");
}

export function formatTaskRow(task: Task, context: TaskFormattingContext = {}): string {
  const parts = [task.id.slice(0, 8), `[${task.status}]`];

  if (task.priority) parts.push(`P${task.priority}`);
  parts.push(task.title);
  if (task.dueDate) parts.push(`due ${formatDate(task.dueDate, task.dueTime)}`);
  if (task.deadline) parts.push(`deadline ${formatDate(task.deadline)}`);
  if (task.estimatedMinutes) parts.push(`~${formatMinutes(task.estimatedMinutes)}`);
  if (task.recurrence) parts.push(task.recurrence);
  if (task.isSomeday) parts.push("someday");
  if (task.dreadLevel) parts.push(`dread ${task.dreadLevel}`);
  if (context.projectName) parts.push(`+${context.projectName}`);
  if (task.tags.length > 0) parts.push(task.tags.map((t) => `#${t.name}`).join(" "));

  return parts.join("  ");
}

export function formatTaskDetail(task: Task, context: TaskFormattingContext = {}): string {
  const lines = [
    task.title,
    `ID: ${task.id}`,
    `Status: ${task.status}`,
    task.priority ? `Priority: P${task.priority}` : "Priority: none",
    task.dueDate ? `Due: ${formatDate(task.dueDate, task.dueTime)}` : "Due: none",
    task.deadline ? `Deadline: ${formatDate(task.deadline)}` : "Deadline: none",
    task.estimatedMinutes ? `Estimate: ${formatMinutes(task.estimatedMinutes)}` : "Estimate: none",
    context.projectName ? `Project: +${context.projectName}` : "Project: none",
    task.tags.length > 0 ? `Tags: ${task.tags.map((t) => `#${t.name}`).join(" ")}` : "Tags: none",
    task.recurrence ? `Recurrence: ${task.recurrence}` : "Recurrence: none",
    `Someday: ${task.isSomeday ? "yes" : "no"}`,
    task.dreadLevel ? `Dread: ${task.dreadLevel}` : "Dread: none",
    task.description ? `Description: ${task.description}` : null,
    task.completedAt ? `Completed: ${formatDate(task.completedAt, true)}` : null,
    `Created: ${formatDate(task.createdAt, true)}`,
    `Updated: ${formatDate(task.updatedAt, true)}`,
  ];

  return lines.filter((line): line is string => Boolean(line)).join("\n");
}
