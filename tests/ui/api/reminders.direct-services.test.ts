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

describe("reminder UI API direct adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const operation of Object.values(state.operations.reminders)) {
      operation.mockResolvedValue({});
    }
    state.operations.reminders.claimDue.mockResolvedValue([]);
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
});
