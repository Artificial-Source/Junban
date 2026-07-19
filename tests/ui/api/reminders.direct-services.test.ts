import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateOperationIdentity } from "../../../src/utils/ids.js";

const state = vi.hoisted(() => ({
  operations: {
    reminders: {
      acquireOwner: vi.fn(),
      renewOwner: vi.fn(),
      releaseOwner: vi.fn(),
      claimDue: vi.fn(),
      delivered: vi.fn(),
      failed: vi.fn(),
    },
  },
}));

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => true,
  BASE: "/api",
  apiFetch: vi.fn(),
  handleResponse: vi.fn(),
}));
vi.mock("../../../src/ui/api/direct-services.js", () => ({
  executeDirectOperationMutation: (
    operation: (
      operations: typeof state.operations,
      mutation: { idempotencyKey?: string },
    ) => Promise<unknown>,
    mutation: { idempotencyKey?: string },
  ) => operation(state.operations, mutation),
}));

import {
  acquireReminderOwner,
  claimDueReminders,
  markReminderDelivered,
  markReminderFailed,
  releaseReminderOwner,
  renewReminderOwner,
} from "../../../src/ui/api/reminders.js";

function occurrence(status: "pending" | "claimed" | "delivered" = "claimed") {
  return {
    id: "occurrence-1",
    taskId: "task-1",
    scheduledAt: "2026-07-13T12:00:00.000Z",
    status,
    claimOwner: status === "claimed" ? "owner-a" : null,
    claimExpiresAt: status === "claimed" ? "2026-07-13T12:01:30.000Z" : null,
    attempts: 1,
    nextAttemptAt: "2026-07-13T12:00:00.000Z",
    deliveredAt: status === "delivered" ? "2026-07-13T12:00:01.000Z" : null,
    deliveredChannel: status === "delivered" ? "native" : null,
    lastError: null,
    createdAt: "2026-07-13T12:00:00.000Z",
    updatedAt: "2026-07-13T12:00:01.000Z",
  };
}

describe("reminder UI API direct adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.operations.reminders.acquireOwner.mockResolvedValue({ acquired: true, lease: null });
    state.operations.reminders.renewOwner.mockResolvedValue({ acquired: true, lease: null });
    state.operations.reminders.releaseOwner.mockResolvedValue({ released: true });
    state.operations.reminders.claimDue.mockResolvedValue([]);
    state.operations.reminders.delivered.mockResolvedValue(occurrence("delivered"));
    state.operations.reminders.failed.mockResolvedValue(occurrence("pending"));
  });

  it("routes every operation through the shared contract with its retained identity", async () => {
    const identities = {
      acquire: generateOperationIdentity(),
      renew: generateOperationIdentity(),
      release: generateOperationIdentity(),
      claim: generateOperationIdentity(),
      delivered: generateOperationIdentity(),
      failed: generateOperationIdentity(),
    };
    await acquireReminderOwner("owner-a", identities.acquire);
    await renewReminderOwner("owner-a", identities.renew);
    await releaseReminderOwner("owner-a", identities.release);
    await claimDueReminders("owner-a", identities.claim, 20);
    await markReminderDelivered("occurrence-1", "owner-a", "native", identities.delivered);
    await markReminderFailed("occurrence-1", "owner-a", "channel failed", identities.failed);

    expect(state.operations.reminders.acquireOwner).toHaveBeenCalledWith(
      { ownerId: "owner-a" },
      { idempotencyKey: identities.acquire },
    );
    expect(state.operations.reminders.renewOwner).toHaveBeenCalledWith(
      { ownerId: "owner-a" },
      { idempotencyKey: identities.renew },
    );
    expect(state.operations.reminders.releaseOwner).toHaveBeenCalledWith(
      { ownerId: "owner-a" },
      { idempotencyKey: identities.release },
    );
    expect(state.operations.reminders.claimDue).toHaveBeenCalledWith(
      { ownerId: "owner-a", limit: 20 },
      { idempotencyKey: identities.claim },
    );
    expect(state.operations.reminders.delivered).toHaveBeenCalledWith(
      "occurrence-1",
      { ownerId: "owner-a", channel: "native" },
      { idempotencyKey: identities.delivered },
    );
    expect(state.operations.reminders.failed).toHaveBeenCalledWith(
      "occurrence-1",
      { ownerId: "owner-a", error: "channel failed" },
      { idempotencyKey: identities.failed },
    );
  });

  it.each([
    [
      "acquire",
      state.operations.reminders.acquireOwner,
      (key: string) => acquireReminderOwner("owner-a", key),
    ],
    [
      "renew",
      state.operations.reminders.renewOwner,
      (key: string) => renewReminderOwner("owner-a", key),
    ],
    [
      "release",
      state.operations.reminders.releaseOwner,
      (key: string) => releaseReminderOwner("owner-a", key),
    ],
    [
      "claim",
      state.operations.reminders.claimDue,
      (key: string) => claimDueReminders("owner-a", key),
    ],
    [
      "delivered",
      state.operations.reminders.delivered,
      (key: string) => markReminderDelivered("occurrence-1", "owner-a", "native", key),
    ],
    [
      "failed",
      state.operations.reminders.failed,
      (key: string) => markReminderFailed("occurrence-1", "owner-a", "temporary", key),
    ],
  ])(
    "rejects malformed direct %s results through the same runtime contract",
    async (_name, mock, operation) => {
      mock.mockResolvedValueOnce({});
      await expect(operation(generateOperationIdentity())).rejects.toThrow(/invalid result/i);
    },
  );
});
