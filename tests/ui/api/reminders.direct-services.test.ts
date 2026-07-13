import { beforeEach, describe, expect, it, vi } from "vitest";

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

describe("reminder UI API direct adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const operation of Object.values(state.operations.reminders)) {
      operation.mockResolvedValue({});
    }
    state.operations.reminders.claimDue.mockResolvedValue([]);
  });

  it("routes every operation through the shared contract with its retained identity", async () => {
    await acquireReminderOwner("owner-a", "acquire-key");
    await renewReminderOwner("owner-a", "renew-key");
    await releaseReminderOwner("owner-a", "release-key");
    await claimDueReminders("owner-a", "claim-key", 20);
    await markReminderDelivered("occurrence-1", "owner-a", "native", "delivered-key");
    await markReminderFailed("occurrence-1", "owner-a", "channel failed", "failed-key");

    expect(state.operations.reminders.acquireOwner).toHaveBeenCalledWith(
      { ownerId: "owner-a" },
      { idempotencyKey: "acquire-key" },
    );
    expect(state.operations.reminders.renewOwner).toHaveBeenCalledWith(
      { ownerId: "owner-a" },
      { idempotencyKey: "renew-key" },
    );
    expect(state.operations.reminders.releaseOwner).toHaveBeenCalledWith(
      { ownerId: "owner-a" },
      { idempotencyKey: "release-key" },
    );
    expect(state.operations.reminders.claimDue).toHaveBeenCalledWith(
      { ownerId: "owner-a", limit: 20 },
      { idempotencyKey: "claim-key" },
    );
    expect(state.operations.reminders.delivered).toHaveBeenCalledWith(
      "occurrence-1",
      { ownerId: "owner-a", channel: "native" },
      { idempotencyKey: "delivered-key" },
    );
    expect(state.operations.reminders.failed).toHaveBeenCalledWith(
      "occurrence-1",
      { ownerId: "owner-a", error: "channel failed" },
      { idempotencyKey: "failed-key" },
    );
  });
});
