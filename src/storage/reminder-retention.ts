import type { ReminderOccurrenceRow } from "./interface.js";

/** Terminal reminder audits are retained for at most 90 days, subject to tighter size caps. */
export const REMINDER_TERMINAL_AUDIT_RETENTION_MS = 90 * 24 * 60 * 60_000;
export const REMINDER_TERMINAL_AUDIT_MAX_ROWS = 2_000;
export const REMINDER_TERMINAL_AUDIT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Hard safety bounds for the Markdown occurrence aggregate. Active/current-intent rows are never
 * compacted, so these limits include the supported task ceiling plus the terminal audit allowance.
 */
export const MARKDOWN_REMINDER_AGGREGATE_MAX_ROWS = 17_000;
export const MARKDOWN_REMINDER_AGGREGATE_MAX_BYTES = 32 * 1024 * 1024;
export const MARKDOWN_REMINDER_LEASE_MAX_BYTES = 2 * 1024;

const encoder = new TextEncoder();

function textBytes(value: string | null): number {
  return value === null ? 0 : encoder.encode(value).byteLength;
}

/** A backend-neutral encoded-size accounting unit for one retained terminal audit row. */
export function reminderTerminalAuditBytes(occurrence: ReminderOccurrenceRow): number {
  return (
    128 +
    textBytes(occurrence.id) +
    textBytes(occurrence.taskId) +
    textBytes(occurrence.scheduledAt) +
    textBytes(occurrence.status) +
    textBytes(occurrence.claimOwner) +
    textBytes(occurrence.claimExpiresAt) +
    textBytes(occurrence.nextAttemptAt) +
    textBytes(occurrence.deliveredAt) +
    textBytes(occurrence.deliveredChannel) +
    textBytes(occurrence.lastError) +
    textBytes(occurrence.createdAt) +
    textBytes(occurrence.updatedAt)
  );
}

/**
 * Select removable terminal audits, retaining the newest rows within age, row, and byte budgets.
 * Pending/claimed rows and terminal rows that still encode a task's current reminder intent are
 * categorically protected and do not consume the removable-audit budget.
 */
export function selectReminderOccurrenceCompaction(
  occurrences: Iterable<ReminderOccurrenceRow>,
  protectedOccurrenceIds: ReadonlySet<string>,
  now: string,
): Set<string> {
  const cutoff = new Date(Date.parse(now) - REMINDER_TERMINAL_AUDIT_RETENTION_MS).toISOString();
  const eligible = Array.from(occurrences).filter(
    (occurrence) =>
      (occurrence.status === "delivered" || occurrence.status === "cancelled") &&
      !protectedOccurrenceIds.has(occurrence.id),
  );
  eligible.sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
  );

  const removable = new Set<string>();
  let retainedRows = 0;
  let retainedBytes = 0;
  for (const occurrence of eligible) {
    const bytes = reminderTerminalAuditBytes(occurrence);
    if (
      occurrence.updatedAt < cutoff ||
      retainedRows >= REMINDER_TERMINAL_AUDIT_MAX_ROWS ||
      retainedBytes + bytes > REMINDER_TERMINAL_AUDIT_MAX_BYTES
    ) {
      removable.add(occurrence.id);
      continue;
    }
    retainedRows += 1;
    retainedBytes += bytes;
  }
  return removable;
}
