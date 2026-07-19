import { z } from "zod";
import type { ReminderDeliveryLeaseRow, ReminderOccurrenceRow } from "../storage/interface.js";

const ReminderTimestampResult = z.string().datetime({ offset: true });

const ReminderDeliveryLeaseResult = z
  .object({
    scope: z.literal("global"),
    ownerId: z.string().min(1),
    expiresAt: ReminderTimestampResult,
    createdAt: ReminderTimestampResult,
    updatedAt: ReminderTimestampResult,
  })
  .strict();

const ReminderOccurrenceResult = z
  .object({
    id: z.string().min(1),
    taskId: z.string().min(1),
    scheduledAt: ReminderTimestampResult,
    status: z.enum(["pending", "claimed", "delivered", "cancelled"]),
    claimOwner: z.string().nullable(),
    claimExpiresAt: ReminderTimestampResult.nullable(),
    attempts: z.number().int().nonnegative(),
    nextAttemptAt: ReminderTimestampResult,
    deliveredAt: ReminderTimestampResult.nullable(),
    deliveredChannel: z.string().nullable(),
    lastError: z.string().nullable(),
    createdAt: ReminderTimestampResult,
    updatedAt: ReminderTimestampResult,
  })
  .strict();

const ReminderLeaseOutcomeResult = z
  .object({
    acquired: z.boolean(),
    lease: ReminderDeliveryLeaseResult.nullable(),
  })
  .strict();

const ReminderReleaseOutcomeResult = z.object({ released: z.boolean() }).strict();
const ReminderClaimOutcomeResult = z.array(ReminderOccurrenceResult);

export interface ReminderLeaseOutcomeResult {
  acquired: boolean;
  lease: ReminderDeliveryLeaseRow | null;
}

export interface ReminderReleaseOutcomeResult {
  released: boolean;
}

class InvalidReminderResultError extends Error {
  constructor(kind: string) {
    super(`Reminder ${kind} returned an invalid result`);
    this.name = "InvalidReminderResultError";
  }
}

function parseResult<T>(schema: z.ZodType<T>, value: unknown, kind: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new InvalidReminderResultError(kind);
  return parsed.data;
}

export function parseReminderLeaseOutcome(value: unknown): ReminderLeaseOutcomeResult {
  return parseResult(ReminderLeaseOutcomeResult, value, "lease mutation");
}

export function parseReminderReleaseOutcome(value: unknown): ReminderReleaseOutcomeResult {
  return parseResult(ReminderReleaseOutcomeResult, value, "release mutation");
}

export function parseReminderClaimOutcome(value: unknown): ReminderOccurrenceRow[] {
  return parseResult(ReminderClaimOutcomeResult, value, "claim mutation");
}

export function parseReminderOccurrenceOutcome(value: unknown): ReminderOccurrenceRow {
  return parseResult(ReminderOccurrenceResult, value, "occurrence mutation");
}
