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

describe("reminder UI API fetch adapter", () => {
  it.each([
    [acquireReminderOwner, "/api/reminders/owner/acquire"],
    [renewReminderOwner, "/api/reminders/owner/renew"],
    [releaseReminderOwner, "/api/reminders/owner/release"],
  ])("sends stable idempotency for owner operations %#", async (operation, path) => {
    const identity = generateOperationIdentity();
    mockFetch.mockResolvedValueOnce(response({ acquired: true, lease: null }));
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
    mockFetch.mockResolvedValue(response({ id: "occurrence/id" }));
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

  it("rejects empty idempotency keys before issuing a request", async () => {
    await expect(acquireReminderOwner("owner-a", "   ")).rejects.toThrow(
      "idempotency key is required",
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
