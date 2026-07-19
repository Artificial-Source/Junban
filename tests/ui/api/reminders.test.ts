import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateOperationIdentity } from "../../../src/utils/ids.js";

vi.mock("../../../src/utils/tauri.js", () => ({ isTauri: () => false }));
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import {
  acquireReminderOwner,
  claimDueReminders,
  markReminderDelivered,
  markReminderFailed,
  releaseReminderOwner,
  renewReminderOwner,
} from "../../../src/ui/api/reminders.js";

beforeEach(() => vi.clearAllMocks());

function response(value: unknown) {
  return { ok: true, json: async () => value };
}

function occurrence(status: "pending" | "claimed" | "delivered" | "cancelled" = "claimed") {
  return {
    id: "occurrence/id",
    taskId: "task-1",
    scheduledAt: "2026-07-13T12:00:00.000Z",
    status,
    claimOwner: status === "claimed" ? "owner-a" : null,
    claimExpiresAt: status === "claimed" ? "2026-07-13T12:01:30.000Z" : null,
    attempts: 1,
    nextAttemptAt: "2026-07-13T12:00:00.000Z",
    deliveredAt: status === "delivered" ? "2026-07-13T12:00:01.000Z" : null,
    deliveredChannel: status === "delivered" ? "toast" : null,
    lastError: null,
    createdAt: "2026-07-13T12:00:00.000Z",
    updatedAt: "2026-07-13T12:00:01.000Z",
  };
}

describe("reminder UI API fetch adapter", () => {
  it.each([
    [acquireReminderOwner, "/api/reminders/owner/acquire", { acquired: true, lease: null }],
    [renewReminderOwner, "/api/reminders/owner/renew", { acquired: true, lease: null }],
    [releaseReminderOwner, "/api/reminders/owner/release", { released: true }],
  ])("sends stable idempotency for owner operations %#", async (operation, path, result) => {
    const identity = generateOperationIdentity();
    mockFetch.mockResolvedValueOnce(response(result));
    await operation("owner-a", identity);

    expect(mockFetch).toHaveBeenCalledWith(
      path,
      expect.objectContaining({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": identity,
        },
        body: JSON.stringify({ ownerId: "owner-a" }),
      }),
    );
  });

  it("claims a bounded batch through the durable endpoint", async () => {
    mockFetch.mockResolvedValueOnce(response([]));
    await claimDueReminders("owner-a", generateOperationIdentity(), 20);
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/reminders/claim",
      expect.objectContaining({
        body: JSON.stringify({ ownerId: "owner-a", limit: 20 }),
      }),
    );
  });

  it("records delivery and failure without putting payload data in the URL", async () => {
    mockFetch.mockResolvedValue(response(occurrence("delivered")));
    await markReminderDelivered("occurrence/id", "owner-a", "toast", generateOperationIdentity());
    await markReminderFailed(
      "occurrence/id",
      "owner-a",
      "channel failed",
      generateOperationIdentity(),
    );

    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      "/api/reminders/occurrence%2Fid/delivered",
      expect.objectContaining({
        body: JSON.stringify({ ownerId: "owner-a", channel: "toast" }),
      }),
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      "/api/reminders/occurrence%2Fid/failed",
      expect.objectContaining({
        body: JSON.stringify({ ownerId: "owner-a", error: "channel failed" }),
      }),
    );
  });

  it.each([
    ["acquire", (key: string) => acquireReminderOwner("owner-a", key)],
    ["renew", (key: string) => renewReminderOwner("owner-a", key)],
    ["release", (key: string) => releaseReminderOwner("owner-a", key)],
    ["claim", (key: string) => claimDueReminders("owner-a", key, 20)],
    ["delivered", (key: string) => markReminderDelivered("occurrence/id", "owner-a", "toast", key)],
    ["failed", (key: string) => markReminderFailed("occurrence/id", "owner-a", "temporary", key)],
  ])("rejects malformed 2xx %s results and permits same-key replay", async (_name, operation) => {
    const identity = generateOperationIdentity();
    mockFetch.mockResolvedValue(response({}));

    await expect(operation(identity)).rejects.toThrow(/invalid result/i);
    await expect(operation(identity)).rejects.toThrow(/invalid result/i);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    for (const [, init] of mockFetch.mock.calls) {
      expect(init).toMatchObject({ headers: { "Idempotency-Key": identity } });
    }
  });

  it("rejects empty idempotency keys before issuing a request", async () => {
    await expect(acquireReminderOwner("owner-a", "   ")).rejects.toThrow(
      "Invalid Idempotency-Key header",
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
