import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { ReminderDeliveryLeaseRow, ReminderOccurrenceRow } from "../../storage/interface.js";
import { BASE, apiFetch, handleResponse, useDirectServices } from "./helpers.js";
import { executeDirectOperationMutation } from "./direct-services.js";

export interface ReminderLeaseOutcome {
  acquired: boolean;
  lease: ReminderDeliveryLeaseRow | null;
}

export interface ReminderReleaseOutcome {
  released: boolean;
}

function mutation(idempotencyKey: string): ApplicationMutationOptions {
  const normalized = idempotencyKey.trim();
  if (!normalized) throw new TypeError("Reminder mutation idempotency key is required");
  return { idempotencyKey: normalized };
}

async function postReminder<T>(
  path: string,
  body: unknown,
  idempotencyKey: string,
  keepalive = false,
): Promise<T> {
  const retained = mutation(idempotencyKey);
  return handleResponse<T>(
    await apiFetch(`${BASE}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": retained.idempotencyKey!,
      },
      body: JSON.stringify(body),
      keepalive,
    }),
  );
}

export async function acquireReminderOwner(
  ownerId: string,
  idempotencyKey: string,
): Promise<ReminderLeaseOutcome> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.reminders.acquireOwner({ ownerId }, retained),
      mutation(idempotencyKey),
    );
  }
  return postReminder<ReminderLeaseOutcome>(
    "/reminders/owner/acquire",
    { ownerId },
    idempotencyKey,
  );
}

export async function renewReminderOwner(
  ownerId: string,
  idempotencyKey: string,
): Promise<ReminderLeaseOutcome> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.reminders.renewOwner({ ownerId }, retained),
      mutation(idempotencyKey),
    );
  }
  return postReminder<ReminderLeaseOutcome>("/reminders/owner/renew", { ownerId }, idempotencyKey);
}

export async function releaseReminderOwner(
  ownerId: string,
  idempotencyKey: string,
): Promise<ReminderReleaseOutcome> {
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.reminders.releaseOwner({ ownerId }, retained),
      mutation(idempotencyKey),
    );
  }
  return postReminder<ReminderReleaseOutcome>(
    "/reminders/owner/release",
    { ownerId },
    idempotencyKey,
    true,
  );
}

export async function claimDueReminders(
  ownerId: string,
  idempotencyKey: string,
  limit?: number,
): Promise<ReminderOccurrenceRow[]> {
  const input = { ownerId, ...(limit === undefined ? {} : { limit }) };
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.reminders.claimDue(input, retained),
      mutation(idempotencyKey),
    );
  }
  return postReminder<ReminderOccurrenceRow[]>("/reminders/claim", input, idempotencyKey);
}

export async function markReminderDelivered(
  occurrenceId: string,
  ownerId: string,
  channel: string,
  idempotencyKey: string,
): Promise<ReminderOccurrenceRow> {
  const input = { ownerId, channel };
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.reminders.delivered(occurrenceId, input, retained),
      mutation(idempotencyKey),
    );
  }
  return postReminder<ReminderOccurrenceRow>(
    `/reminders/${encodeURIComponent(occurrenceId)}/delivered`,
    input,
    idempotencyKey,
  );
}

export async function markReminderFailed(
  occurrenceId: string,
  ownerId: string,
  error: string,
  idempotencyKey: string,
): Promise<ReminderOccurrenceRow> {
  const input = { ownerId, error };
  if (useDirectServices()) {
    return executeDirectOperationMutation(
      (operations, retained) => operations.reminders.failed(occurrenceId, input, retained),
      mutation(idempotencyKey),
    );
  }
  return postReminder<ReminderOccurrenceRow>(
    `/reminders/${encodeURIComponent(occurrenceId)}/failed`,
    input,
    idempotencyKey,
  );
}
