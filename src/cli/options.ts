import { ValidationError } from "../core/errors.js";
import { parseDate, type ParsedDate } from "../parser/nlp.js";

export function parsePriorityOption(value: string): number {
  const priority = Number(value);
  if (!Number.isInteger(priority) || priority < 1 || priority > 4) {
    throw new ValidationError("Priority must be a whole number from 1 to 4.");
  }
  return priority;
}

export type ProjectViewOption = "list" | "board" | "calendar";

export function parseProjectViewOption(value: string): ProjectViewOption {
  const normalized = value.trim().toLowerCase();
  if (!["list", "board", "calendar"].includes(normalized)) {
    throw new ValidationError("View must be list, board, or calendar.");
  }
  return normalized as ProjectViewOption;
}

export function parseDateKeyOption(value: string, label: string): string {
  const normalized = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw new ValidationError(`${label} must be in YYYY-MM-DD format.`);
  }

  const date = new Date(`${normalized}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== normalized) {
    throw new ValidationError(`${label} must be a valid calendar date.`);
  }

  return normalized;
}

export function parsePositiveIntegerOption(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ValidationError(`${label} must be a positive whole number.`);
  }
  return parsed;
}

export function parseDateOption(value: string, label: string): ParsedDate {
  const parsed = parseDate(value);
  if (!parsed) {
    throw new ValidationError(`Could not parse ${label}: "${value}"`);
  }
  return parsed;
}

export function parseTagsOption(value: string | string[]): string[] {
  const raw = Array.isArray(value) ? value.join(",") : value;
  const tags = raw
    .split(/[\s,]+/)
    .map((tag) => tag.trim().replace(/^#/, "").toLowerCase())
    .filter(Boolean);

  if (tags.length === 0) {
    throw new ValidationError("Tags must include at least one tag name.");
  }

  return [...new Set(tags)];
}

export function parseEstimateOption(value: string): number {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    throw new ValidationError("Estimate must not be empty.");
  }

  const compoundMatch = normalized.match(/^(\d+)h(\d+)m$/);
  if (compoundMatch) {
    const minutes = Number(compoundMatch[1]) * 60 + Number(compoundMatch[2]);
    if (minutes > 0) return minutes;
  }

  const durationMatch = normalized.match(/^(\d+(?:\.\d+)?)(m|h)$/);
  if (durationMatch) {
    const amount = Number(durationMatch[1]);
    const minutes = durationMatch[2] === "h" ? Math.round(amount * 60) : Math.round(amount);
    if (minutes > 0) return minutes;
  }

  const minutes = Number(normalized);
  if (Number.isInteger(minutes) && minutes > 0) return minutes;

  throw new ValidationError("Estimate must be minutes or a duration like 30m, 1h, or 1h30m.");
}

export function parseRecurrenceOption(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, " ");
  const simpleRules = new Set(["daily", "weekly", "monthly", "yearly", "weekdays"]);
  if (simpleRules.has(normalized)) return normalized;

  const intervalMatch = normalized.match(/^every\s+(\d+)\s+(day|week)s?$/);
  if (intervalMatch) {
    const count = Number(intervalMatch[1]);
    if (count < 1) {
      throw new ValidationError("Recurrence interval must be greater than zero.");
    }
    const unit = intervalMatch[2];
    return `every ${count} ${unit}${count === 1 ? "" : "s"}`;
  }

  throw new ValidationError(
    "Recurrence must be daily, weekly, monthly, yearly, weekdays, every N days, or every N weeks.",
  );
}

export function startOfDayIso(date: Date): string {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.toISOString();
}

export function endOfDayIso(date: Date): string {
  const copy = new Date(date);
  copy.setHours(23, 59, 59, 999);
  return copy.toISOString();
}
