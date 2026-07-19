import {
  applicationMutationOptionsFromIdempotencyKey,
  type ApplicationMutationOptions,
} from "../../application/operations.js";
import {
  parseReminderClaimOutcome,
  parseReminderLeaseOutcome,
  parseReminderOccurrenceOutcome,
  parseReminderReleaseOutcome,
} from "../../application/reminder-results.js";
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
  return applicationMutationOptionsFromIdempotencyKey(idempotencyKey)!;
}

async function postReminder<T>(
  path: string,
  body: unknown,
  idempotencyKey: string,
  parse: (value: unknown) => T,
  keepalive = false,
): Promise<T> {
  const retained = mutation(idempotencyKey);
  const value = await handleResponse<unknown>(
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
  return parse(value);
}

export async function acquireReminderOwner(
  ownerId: string,
  idempotencyKey: string,
): Promise<ReminderLeaseOutcome> {
  if (useDirectServices()) {
    return parseReminderLeaseOutcome(
      await executeDirectOperationMutation(
        (operations, retained) => operations.reminders.acquireOwner({ ownerId }, retained),
        mutation(idempotencyKey),
      ),
    );
  }
  return postReminder(
    "/reminders/owner/acquire",
    { ownerId },
    idempotencyKey,
    parseReminderLeaseOutcome,
  );
}

export async function renewReminderOwner(
  ownerId: string,
  idempotencyKey: string,
): Promise<ReminderLeaseOutcome> {
  if (useDirectServices()) {
    return parseReminderLeaseOutcome(
      await executeDirectOperationMutation(
        (operations, retained) => operations.reminders.renewOwner({ ownerId }, retained),
        mutation(idempotencyKey),
      ),
    );
  }
  return postReminder(
    "/reminders/owner/renew",
    { ownerId },
    idempotencyKey,
    parseReminderLeaseOutcome,
  );
}

export async function releaseReminderOwner(
  ownerId: string,
  idempotencyKey: string,
): Promise<ReminderReleaseOutcome> {
  if (useDirectServices()) {
    return parseReminderReleaseOutcome(
      await executeDirectOperationMutation(
        (operations, retained) => operations.reminders.releaseOwner({ ownerId }, retained),
        mutation(idempotencyKey),
      ),
    );
  }
  return postReminder(
    "/reminders/owner/release",
    { ownerId },
    idempotencyKey,
    parseReminderReleaseOutcome,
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
    return parseReminderClaimOutcome(
      await executeDirectOperationMutation(
        (operations, retained) => operations.reminders.claimDue(input, retained),
        mutation(idempotencyKey),
      ),
    );
  }
  return postReminder("/reminders/claim", input, idempotencyKey, parseReminderClaimOutcome);
}

export async function markReminderDelivered(
  occurrenceId: string,
  ownerId: string,
  channel: string,
  idempotencyKey: string,
): Promise<ReminderOccurrenceRow> {
  const input = { ownerId, channel };
  if (useDirectServices()) {
    return parseReminderOccurrenceOutcome(
      await executeDirectOperationMutation(
        (operations, retained) => operations.reminders.delivered(occurrenceId, input, retained),
        mutation(idempotencyKey),
      ),
    );
  }
  return postReminder(
    `/reminders/${encodeURIComponent(occurrenceId)}/delivered`,
    input,
    idempotencyKey,
    parseReminderOccurrenceOutcome,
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
    return parseReminderOccurrenceOutcome(
      await executeDirectOperationMutation(
        (operations, retained) => operations.reminders.failed(occurrenceId, input, retained),
        mutation(idempotencyKey),
      ),
    );
  }
  return postReminder(
    `/reminders/${encodeURIComponent(occurrenceId)}/failed`,
    input,
    idempotencyKey,
    parseReminderOccurrenceOutcome,
  );
}
