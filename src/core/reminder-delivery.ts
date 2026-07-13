import { z } from "zod";
import { ConflictError } from "./errors.js";
import type {
  IStorage,
  ReminderClaimMutationResult,
  ReminderDeliveryDiagnostics,
  ReminderDeliveryLeaseRow,
  ReminderOccurrenceRow,
} from "../storage/interface.js";
import {
  REMINDER_DELIVERY_CHANNEL_MAX_LENGTH,
  REMINDER_ERROR_MAX_LENGTH,
  REMINDER_OWNER_ID_MAX_LENGTH,
  hasReminderControlCharacters,
  normalizeReminderTimestamp,
  sanitizeReminderError,
} from "../storage/interface.js";

/** Runtime coordination constants. They are intentionally not user configuration. */
export const REMINDER_OWNER_LEASE_DURATION_MS = 90_000;
export const REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS = 30_000;
export const REMINDER_CLAIM_DURATION_MS = 90_000;
export const REMINDER_DEFAULT_CLAIM_BATCH_SIZE = 20;
export const REMINDER_MAX_CLAIM_BATCH_SIZE = 100;
export const REMINDER_RETRY_BASE_DELAY_MS = 30_000;
export const REMINDER_RETRY_MAX_DELAY_MS = 60 * 60_000;

const BoundedPrintableText = (maximum: number, label: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .refine(
      (value) => !hasReminderControlCharacters(value),
      `${label} contains control characters`,
    );

export const ReminderOwnerInput = z
  .object({
    ownerId: BoundedPrintableText(REMINDER_OWNER_ID_MAX_LENGTH, "ownerId"),
  })
  .strict();

export const ClaimDueRemindersInput = ReminderOwnerInput.extend({
  limit: z.number().int().min(1).max(REMINDER_MAX_CLAIM_BATCH_SIZE).optional(),
}).strict();

export const CompleteReminderDeliveryInput = ReminderOwnerInput.extend({
  channel: BoundedPrintableText(REMINDER_DELIVERY_CHANNEL_MAX_LENGTH, "channel"),
}).strict();

export const FailReminderDeliveryInput = ReminderOwnerInput.extend({
  // Bound request parsing before sanitizing to the smaller persisted limit.
  error: z.string().max(REMINDER_ERROR_MAX_LENGTH * 10),
}).strict();

export interface ReminderLeaseOutcome {
  acquired: boolean;
  lease: ReminderDeliveryLeaseRow | null;
}

export interface ReminderReleaseOutcome {
  released: boolean;
}

export type ReminderDeliveryClock = () => Date;

export interface ReminderDeliveryServiceOptions {
  now?: ReminderDeliveryClock;
}

function addMilliseconds(timestamp: string, milliseconds: number): string {
  return new Date(Date.parse(timestamp) + milliseconds).toISOString();
}

/**
 * Transport-neutral durable reminder delivery coordinator.
 *
 * Storage owns every atomic state transition. This service owns fixed lease,
 * claim, batch, validation, and retry policies plus an injectable clock.
 */
export class ReminderDeliveryService {
  private readonly clock: ReminderDeliveryClock;

  constructor(
    private readonly storage: IStorage,
    options: ReminderDeliveryServiceOptions = {},
  ) {
    this.clock = options.now ?? (() => new Date());
  }

  private now(): string {
    return normalizeReminderTimestamp(this.clock().toISOString());
  }

  acquireOwner(ownerId: string): ReminderLeaseOutcome {
    const now = this.now();
    const result = this.storage.acquireReminderDeliveryLease(
      ownerId,
      now,
      addMilliseconds(now, REMINDER_OWNER_LEASE_DURATION_MS),
    );
    return { acquired: result.lease?.ownerId === ownerId, lease: result.lease };
  }

  renewOwner(ownerId: string): ReminderLeaseOutcome {
    const now = this.now();
    const result = this.storage.renewReminderDeliveryLease(
      ownerId,
      now,
      addMilliseconds(now, REMINDER_OWNER_LEASE_DURATION_MS),
    );
    return { acquired: result.lease?.ownerId === ownerId, lease: result.lease };
  }

  releaseOwner(ownerId: string): ReminderReleaseOutcome {
    return { released: this.storage.releaseReminderDeliveryLease(ownerId).changes > 0 };
  }

  reconcile(): ReturnType<IStorage["reconcileReminderOccurrences"]> {
    return this.storage.reconcileReminderOccurrences(this.now());
  }

  claimDue(
    ownerId: string,
    limit = REMINDER_DEFAULT_CLAIM_BATCH_SIZE,
  ): ReminderClaimMutationResult {
    const now = this.now();
    return this.storage.claimDueReminderOccurrences(
      ownerId,
      now,
      addMilliseconds(now, REMINDER_CLAIM_DURATION_MS),
      Math.min(Math.max(1, limit), REMINDER_MAX_CLAIM_BATCH_SIZE),
    );
  }

  delivered(occurrenceId: string, ownerId: string, channel: string): ReminderOccurrenceRow {
    const result = this.storage.completeReminderOccurrence(
      occurrenceId,
      ownerId,
      this.now(),
      channel,
    );
    if (!result.occurrence) {
      throw new ConflictError("Reminder occurrence is not claimed by this delivery owner");
    }
    return result.occurrence;
  }

  failed(occurrenceId: string, ownerId: string, error: string): ReminderOccurrenceRow {
    const failedAt = this.now();
    const occurrence = this.storage
      .getReminderDeliveryDiagnostics(failedAt)
      .occurrences.find((candidate) => candidate.id === occurrenceId);
    const attempts = Math.max(1, occurrence?.attempts ?? 1);
    const retryDelay = Math.min(
      REMINDER_RETRY_BASE_DELAY_MS * 2 ** Math.min(attempts - 1, 16),
      REMINDER_RETRY_MAX_DELAY_MS,
    );
    const result = this.storage.failReminderOccurrence(
      occurrenceId,
      ownerId,
      failedAt,
      addMilliseconds(failedAt, retryDelay),
      sanitizeReminderError(error),
    );
    if (!result.occurrence) {
      throw new ConflictError("Reminder occurrence is not claimed by this delivery owner");
    }
    return result.occurrence;
  }

  diagnostics(): ReminderDeliveryDiagnostics {
    return this.storage.getReminderDeliveryDiagnostics(this.now());
  }
}
