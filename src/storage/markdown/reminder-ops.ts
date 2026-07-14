import type {
  ReminderClaimMutationResult,
  ReminderDeliveryDiagnostics,
  ReminderLeaseMutationResult,
  ReminderOccurrenceMutationResult,
  ReminderOccurrenceRow,
  ReminderReconcileResult,
} from "../interface.js";
import {
  REMINDER_DELIVERY_CHANNEL_MAX_LENGTH,
  REMINDER_DELIVERY_LEASE_SCOPE,
  REMINDER_OWNER_ID_MAX_LENGTH,
  hasReminderControlCharacters,
  normalizeReminderTimestamp,
  reminderOccurrenceId,
  sanitizeReminderError,
} from "../interface.js";
import type { MarkdownIndexes, TaskRow } from "./types.js";
import { selectReminderOccurrenceCompaction } from "../reminder-retention.js";
import { persistReminderLease, persistReminders } from "./persistence.js";
import { rewriteTaskFile } from "./task-ops.js";

function cloneOccurrence(row: ReminderOccurrenceRow): ReminderOccurrenceRow {
  return { ...row };
}

function persistRemindersForMutation(idx: MarkdownIndexes): void {
  if (idx.transaction) idx.pendingRemindersPersistence = true;
  else persistReminders(idx);
}

function normalizedTaskReminder(task: TaskRow | undefined): string | null {
  if (!task || task.status !== "pending" || !task.remindAt) return null;
  try {
    return normalizeReminderTimestamp(task.remindAt);
  } catch {
    return null;
  }
}

function assertOwner(ownerId: string): void {
  if (
    !ownerId ||
    ownerId.length > REMINDER_OWNER_ID_MAX_LENGTH ||
    hasReminderControlCharacters(ownerId)
  ) {
    throw new TypeError("Reminder delivery owner ID is invalid");
  }
}

export function acquireReminderDeliveryLease(
  idx: MarkdownIndexes,
  ownerId: string,
  nowInput: string,
  expiresAtInput: string,
): ReminderLeaseMutationResult {
  assertOwner(ownerId);
  const now = normalizeReminderTimestamp(nowInput);
  const expiresAt = normalizeReminderTimestamp(expiresAtInput);
  if (expiresAt <= now) throw new RangeError("Reminder owner lease must expire in the future");
  const current = idx.reminderDeliveryLease;
  if (current && current.ownerId !== ownerId && current.expiresAt > now) {
    return { changes: 0, lease: { ...current } };
  }

  idx.reminderDeliveryLease = current
    ? { ...current, ownerId, expiresAt, updatedAt: now }
    : {
        scope: REMINDER_DELIVERY_LEASE_SCOPE,
        ownerId,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      };
  persistReminderLease(idx);
  return { changes: 1, lease: { ...idx.reminderDeliveryLease } };
}

export function renewReminderDeliveryLease(
  idx: MarkdownIndexes,
  ownerId: string,
  nowInput: string,
  expiresAtInput: string,
): ReminderLeaseMutationResult {
  assertOwner(ownerId);
  const now = normalizeReminderTimestamp(nowInput);
  const expiresAt = normalizeReminderTimestamp(expiresAtInput);
  if (expiresAt <= now) throw new RangeError("Reminder owner lease must expire in the future");
  const current = idx.reminderDeliveryLease;
  if (!current || current.ownerId !== ownerId || current.expiresAt <= now) {
    return { changes: 0, lease: current ? { ...current } : null };
  }
  idx.reminderDeliveryLease = { ...current, expiresAt, updatedAt: now };
  persistReminderLease(idx);
  return { changes: 1, lease: { ...idx.reminderDeliveryLease } };
}

export function releaseReminderDeliveryLease(
  idx: MarkdownIndexes,
  ownerId: string,
): { changes: number } {
  assertOwner(ownerId);
  if (!idx.reminderDeliveryLease || idx.reminderDeliveryLease.ownerId !== ownerId) {
    return { changes: 0 };
  }
  idx.reminderDeliveryLease = null;
  persistReminderLease(idx);
  return { changes: 1 };
}

export function getReminderOccurrence(
  idx: MarkdownIndexes,
  id: string,
): ReminderOccurrenceRow | undefined {
  const occurrence = idx.reminderOccurrenceIndex.get(id);
  return occurrence ? cloneOccurrence(occurrence) : undefined;
}

export function getReminderOccurrencesByIds(
  idx: MarkdownIndexes,
  ids: string[],
): ReminderOccurrenceRow[] {
  return [...new Set(ids)].flatMap((id) => {
    const occurrence = idx.reminderOccurrenceIndex.get(id);
    return occurrence ? [cloneOccurrence(occurrence)] : [];
  });
}

export function insertReminderOccurrence(idx: MarkdownIndexes, row: ReminderOccurrenceRow): void {
  if (idx.reminderOccurrenceIndex.has(row.id)) {
    throw new Error(`Reminder occurrence already exists: ${row.id}`);
  }
  idx.reminderOccurrenceIndex.set(row.id, cloneOccurrence(row));
  persistRemindersForMutation(idx);
}

export function upsertReminderOccurrences(
  idx: MarkdownIndexes,
  rows: ReminderOccurrenceRow[],
): { changes: number } {
  if (rows.length === 0) return { changes: 0 };
  for (const row of rows) idx.reminderOccurrenceIndex.set(row.id, cloneOccurrence(row));
  persistRemindersForMutation(idx);
  return { changes: rows.length };
}

export function deleteReminderOccurrence(idx: MarkdownIndexes, id: string): { changes: number } {
  if (!idx.reminderOccurrenceIndex.delete(id)) return { changes: 0 };
  persistRemindersForMutation(idx);
  return { changes: 1 };
}

function currentReminderOccurrenceIds(idx: MarkdownIndexes): Set<string> {
  const current = new Set<string>();
  for (const entry of idx.taskIndex.values()) {
    const scheduledAt = normalizedTaskReminder(entry.row);
    if (scheduledAt) current.add(reminderOccurrenceId(entry.row.id, scheduledAt));
  }
  return current;
}

function compactReminderOccurrences(idx: MarkdownIndexes, now: string): number {
  const removable = selectReminderOccurrenceCompaction(
    idx.reminderOccurrenceIndex.values(),
    currentReminderOccurrenceIds(idx),
    now,
  );
  for (const id of removable) idx.reminderOccurrenceIndex.delete(id);
  return removable.size;
}

export function reconcileReminderOccurrences(
  idx: MarkdownIndexes,
  nowInput: string,
): ReminderReconcileResult {
  const now = normalizeReminderTimestamp(nowInput);
  let materialized = 0;
  let reactivated = 0;
  let cancelled = 0;
  let releasedClaims = 0;

  for (const [id, occurrence] of idx.reminderOccurrenceIndex) {
    if (occurrence.status === "delivered") continue;
    const reminder = normalizedTaskReminder(idx.taskIndex.get(occurrence.taskId)?.row);
    if (reminder !== occurrence.scheduledAt) {
      if (occurrence.status !== "cancelled") {
        idx.reminderOccurrenceIndex.set(id, {
          ...occurrence,
          status: "cancelled",
          claimOwner: null,
          claimExpiresAt: null,
          deliveredAt: null,
          deliveredChannel: null,
          updatedAt: now,
        });
        cancelled += 1;
      }
      continue;
    }
    if (occurrence.status === "cancelled") {
      idx.reminderOccurrenceIndex.set(id, {
        ...occurrence,
        status: "pending",
        claimOwner: null,
        claimExpiresAt: null,
        attempts: 0,
        nextAttemptAt: occurrence.scheduledAt,
        deliveredAt: null,
        deliveredChannel: null,
        lastError: null,
        updatedAt: now,
      });
      reactivated += 1;
      continue;
    }
    if (
      occurrence.status === "claimed" &&
      occurrence.claimExpiresAt !== null &&
      occurrence.claimExpiresAt <= now
    ) {
      idx.reminderOccurrenceIndex.set(id, {
        ...occurrence,
        status: "pending",
        claimOwner: null,
        claimExpiresAt: null,
        nextAttemptAt: now,
        updatedAt: now,
      });
      releasedClaims += 1;
    }
  }

  for (const entry of idx.taskIndex.values()) {
    const scheduledAt = normalizedTaskReminder(entry.row);
    if (!scheduledAt) continue;
    const id = reminderOccurrenceId(entry.row.id, scheduledAt);
    if (idx.reminderOccurrenceIndex.has(id)) continue;
    idx.reminderOccurrenceIndex.set(id, {
      id,
      taskId: entry.row.id,
      scheduledAt,
      status: "pending",
      claimOwner: null,
      claimExpiresAt: null,
      attempts: 0,
      nextAttemptAt: scheduledAt,
      deliveredAt: null,
      deliveredChannel: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    materialized += 1;
  }

  const compacted = compactReminderOccurrences(idx, now);
  const changes = materialized + reactivated + cancelled + releasedClaims + compacted;
  if (changes > 0) persistRemindersForMutation(idx);
  return { changes, materialized, reactivated, cancelled, releasedClaims, compacted };
}

export function claimDueReminderOccurrences(
  idx: MarkdownIndexes,
  ownerId: string,
  nowInput: string,
  claimExpiresAtInput: string,
  limit: number,
): ReminderClaimMutationResult {
  assertOwner(ownerId);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("Reminder claim batch limit must be between 1 and 100");
  }
  const now = normalizeReminderTimestamp(nowInput);
  const claimExpiresAt = normalizeReminderTimestamp(claimExpiresAtInput);
  if (claimExpiresAt <= now) throw new RangeError("Reminder claim must expire in the future");
  const lease = idx.reminderDeliveryLease;
  if (!lease || lease.ownerId !== ownerId || lease.expiresAt <= now) {
    return { changes: 0, occurrences: [] };
  }
  const reconciled = reconcileReminderOccurrences(idx, now);

  // A caller may have lost the response after its claim transaction committed. Return the same
  // owner's unexpired rows first without extending them or incrementing attempts.
  const recovered = Array.from(idx.reminderOccurrenceIndex.values())
    .filter(
      (occurrence) =>
        occurrence.status === "claimed" &&
        occurrence.claimOwner === ownerId &&
        occurrence.claimExpiresAt !== null &&
        occurrence.claimExpiresAt > now,
    )
    .sort(
      (left, right) =>
        left.nextAttemptAt.localeCompare(right.nextAttemptAt) ||
        left.scheduledAt.localeCompare(right.scheduledAt) ||
        left.id.localeCompare(right.id),
    )
    .slice(0, limit)
    .map(cloneOccurrence);

  const candidates = Array.from(idx.reminderOccurrenceIndex.values())
    .filter(
      (occurrence) =>
        occurrence.status === "pending" &&
        occurrence.scheduledAt <= now &&
        occurrence.nextAttemptAt <= now,
    )
    .sort(
      (left, right) =>
        left.nextAttemptAt.localeCompare(right.nextAttemptAt) ||
        left.scheduledAt.localeCompare(right.scheduledAt) ||
        left.id.localeCompare(right.id),
    )
    .slice(0, limit - recovered.length);

  const claimed = candidates.map((occurrence) => {
    const next: ReminderOccurrenceRow = {
      ...occurrence,
      status: "claimed",
      claimOwner: ownerId,
      claimExpiresAt,
      attempts: occurrence.attempts + 1,
      updatedAt: now,
    };
    idx.reminderOccurrenceIndex.set(next.id, next);
    return cloneOccurrence(next);
  });
  if (claimed.length > 0) persistRemindersForMutation(idx);
  return {
    changes: reconciled.changes + claimed.length,
    occurrences: [...recovered, ...claimed],
  };
}

export function completeReminderOccurrence(
  idx: MarkdownIndexes,
  occurrenceId: string,
  ownerId: string,
  deliveredAtInput: string,
  channel: string,
): ReminderOccurrenceMutationResult {
  assertOwner(ownerId);
  if (
    !channel ||
    channel.length > REMINDER_DELIVERY_CHANNEL_MAX_LENGTH ||
    hasReminderControlCharacters(channel)
  ) {
    throw new TypeError("Reminder delivery channel is invalid");
  }
  const deliveredAt = normalizeReminderTimestamp(deliveredAtInput);
  const current = idx.reminderOccurrenceIndex.get(occurrenceId);
  if (!current) return { changes: 0, occurrence: null };
  if (current.status === "delivered") {
    return { changes: 0, occurrence: cloneOccurrence(current) };
  }
  if (current.status !== "claimed" || current.claimOwner !== ownerId) {
    return { changes: 0, occurrence: null };
  }

  const delivered: ReminderOccurrenceRow = {
    ...current,
    status: "delivered",
    claimOwner: null,
    claimExpiresAt: null,
    deliveredAt,
    deliveredChannel: channel,
    lastError: null,
    updatedAt: deliveredAt,
  };
  idx.reminderOccurrenceIndex.set(occurrenceId, delivered);
  let taskChanges = 0;
  const task = idx.taskIndex.get(current.taskId)?.row;
  if (task?.remindAt) {
    let normalized: string | null = null;
    try {
      normalized = normalizeReminderTimestamp(task.remindAt);
    } catch {
      // Invalid legacy task values do not authorize clearing.
    }
    if (normalized === current.scheduledAt) {
      task.remindAt = null;
      task.updatedAt = deliveredAt;
      taskChanges = 1;
    }
  }
  const compacted = compactReminderOccurrences(idx, deliveredAt);
  persistRemindersForMutation(idx);
  if (taskChanges > 0) {
    // The task row and occurrence aggregate are committed by one outer vault journal.
    rewriteTaskFile(idx, current.taskId);
  }
  return { changes: 1 + taskChanges + compacted, occurrence: cloneOccurrence(delivered) };
}

export function failReminderOccurrence(
  idx: MarkdownIndexes,
  occurrenceId: string,
  ownerId: string,
  failedAtInput: string,
  retryAtInput: string,
  error: string,
): ReminderOccurrenceMutationResult {
  assertOwner(ownerId);
  const failedAt = normalizeReminderTimestamp(failedAtInput);
  const requestedRetryAt = normalizeReminderTimestamp(retryAtInput);
  const maximumRetryAt = new Date(Date.parse(failedAt) + 60 * 60_000).toISOString();
  const retryAt =
    requestedRetryAt < failedAt
      ? failedAt
      : requestedRetryAt > maximumRetryAt
        ? maximumRetryAt
        : requestedRetryAt;
  const current = idx.reminderOccurrenceIndex.get(occurrenceId);
  if (!current) return { changes: 0, occurrence: null };
  if (current.status === "delivered") {
    return { changes: 0, occurrence: cloneOccurrence(current) };
  }
  if (current.status !== "claimed" || current.claimOwner !== ownerId) {
    return { changes: 0, occurrence: null };
  }

  const stale =
    normalizedTaskReminder(idx.taskIndex.get(current.taskId)?.row) !== current.scheduledAt;
  const next: ReminderOccurrenceRow = stale
    ? {
        ...current,
        status: "cancelled",
        claimOwner: null,
        claimExpiresAt: null,
        deliveredAt: null,
        deliveredChannel: null,
        lastError: sanitizeReminderError(error) || null,
        updatedAt: failedAt,
      }
    : {
        ...current,
        status: "pending",
        claimOwner: null,
        claimExpiresAt: null,
        nextAttemptAt: retryAt,
        deliveredAt: null,
        deliveredChannel: null,
        lastError: sanitizeReminderError(error) || null,
        updatedAt: failedAt,
      };
  idx.reminderOccurrenceIndex.set(occurrenceId, next);
  const compacted = compactReminderOccurrences(idx, failedAt);
  persistRemindersForMutation(idx);
  return { changes: 1 + compacted, occurrence: cloneOccurrence(next) };
}

export function listReminderOccurrencesByTaskIds(
  idx: MarkdownIndexes,
  taskIds: string[],
): ReminderOccurrenceRow[] {
  if (taskIds.length === 0) return [];
  const ids = new Set(taskIds);
  return Array.from(idx.reminderOccurrenceIndex.values())
    .filter((occurrence) => ids.has(occurrence.taskId))
    .map(cloneOccurrence)
    .sort(
      (left, right) =>
        left.scheduledAt.localeCompare(right.scheduledAt) || left.id.localeCompare(right.id),
    );
}

export function getReminderDeliveryDiagnostics(
  idx: MarkdownIndexes,
  nowInput: string,
): ReminderDeliveryDiagnostics {
  const now = normalizeReminderTimestamp(nowInput);
  const occurrences = Array.from(idx.reminderOccurrenceIndex.values(), cloneOccurrence).sort(
    (left, right) =>
      left.scheduledAt.localeCompare(right.scheduledAt) || left.id.localeCompare(right.id),
  );
  const counts = { pending: 0, claimed: 0, delivered: 0, cancelled: 0 };
  let dueCount = 0;
  let nextDueAt: string | null = null;
  for (const occurrence of occurrences) {
    counts[occurrence.status] += 1;
    if (
      occurrence.status === "pending" &&
      occurrence.scheduledAt <= now &&
      occurrence.nextAttemptAt <= now
    ) {
      dueCount += 1;
    }
    if (occurrence.status === "pending") {
      const dueAt =
        occurrence.nextAttemptAt > occurrence.scheduledAt
          ? occurrence.nextAttemptAt
          : occurrence.scheduledAt;
      if (nextDueAt === null || dueAt < nextDueAt) nextDueAt = dueAt;
    }
  }
  return {
    lease: idx.reminderDeliveryLease ? { ...idx.reminderDeliveryLease } : null,
    occurrences,
    counts,
    dueCount,
    nextDueAt,
  };
}
