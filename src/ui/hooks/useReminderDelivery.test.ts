/**
 * Reminder lease/claim/settle + toast fallback with fake timers.
 * Control-plane paths never send Idempotency-Key (covered by client tests too).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { ApiError } from "../api/client";
import { renderHook } from "./test-utils";

const acquireReminderLease = vi.fn();
const renewReminderLease = vi.fn();
const releaseReminderLease = vi.fn();
const claimDueReminders = vi.fn();
const settleReminderDelivered = vi.fn();
const settleReminderFailed = vi.fn();
const markOwnerLostReminders = vi.fn();
const getTask = vi.fn();
const subscribeReminderWakes = vi.fn();

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return {
    ...actual,
    acquireReminderLease: (...args: unknown[]) => acquireReminderLease(...args),
    renewReminderLease: (...args: unknown[]) => renewReminderLease(...args),
    releaseReminderLease: (...args: unknown[]) => releaseReminderLease(...args),
    claimDueReminders: (...args: unknown[]) => claimDueReminders(...args),
    settleReminderDelivered: (...args: unknown[]) => settleReminderDelivered(...args),
    settleReminderFailed: (...args: unknown[]) => settleReminderFailed(...args),
    markOwnerLostReminders: (...args: unknown[]) => markOwnerLostReminders(...args),
    getTask: (...args: unknown[]) => getTask(...args),
    subscribeReminderWakes: (...args: unknown[]) => subscribeReminderWakes(...args),
  };
});

import { useReminderDelivery } from "./useReminderDelivery";

async function flushHook(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function conflictError(message = "operation conflicts with current state"): ApiError {
  return new ApiError(message, {
    status: 409,
    code: "conflict",
    retryable: false,
    requestId: "req-conflict",
  });
}

describe("useReminderDelivery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    acquireReminderLease.mockReset();
    renewReminderLease.mockReset();
    releaseReminderLease.mockReset();
    claimDueReminders.mockReset();
    settleReminderDelivered.mockReset();
    settleReminderFailed.mockReset();
    markOwnerLostReminders.mockReset();
    getTask.mockReset();
    subscribeReminderWakes.mockReset();

    acquireReminderLease.mockResolvedValue({
      fence_term: "fence-1",
      expires_at: "2026-07-23T10:31:30Z",
      updated_at: "2026-07-23T10:30:00Z",
    });
    claimDueReminders.mockResolvedValue({
      reminders: [
        {
          task_id: "task-1",
          remind_at: "2026-07-23T10:29:00Z",
          claim_term: "claim-1",
          claim_attempt: 1,
          claim_expires_at: "2026-07-23T10:31:30Z",
        },
      ],
    });
    getTask.mockResolvedValue({
      id: "task-1",
      title: "Ship docs",
      description: "",
      status: "pending",
      tag_ids: [],
      someday: false,
      revision: 1,
      sort_order: 0,
      created_at: "2026-07-01T00:00:00Z",
      updated_at: "2026-07-01T00:00:00Z",
    });
    settleReminderDelivered.mockResolvedValue(undefined);
    settleReminderFailed.mockResolvedValue(undefined);
    markOwnerLostReminders.mockResolvedValue({ marked: 0 });
    releaseReminderLease.mockResolvedValue(undefined);
    subscribeReminderWakes.mockImplementation(() => () => undefined);

    // No Notification API → toast fallback path.
    // @ts-expect-error test override
    delete globalThis.Notification;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("acquires, claims, presents via toast fallback, and settles delivered", async () => {
    const onInApp = vi.fn().mockResolvedValue(undefined);

    renderHook(() => useReminderDelivery({ enabled: true, onInApp }));

    await flushHook();

    expect(acquireReminderLease).toHaveBeenCalledWith({ lease_secs: 90 });
    expect(markOwnerLostReminders).toHaveBeenCalledWith({ fence_term: "fence-1" });
    expect(claimDueReminders).toHaveBeenCalledWith({
      fence_term: "fence-1",
      limit: 20,
    });
    expect(onInApp).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1", title: "Ship docs" }),
    );
    expect(settleReminderDelivered).toHaveBeenCalledWith(
      expect.objectContaining({
        fence_term: "fence-1",
        task_id: "task-1",
        claim_attempt: 1,
        channel: "in_app",
      }),
    );
    expect(settleReminderFailed).not.toHaveBeenCalled();
  });

  it("settles failed when presentation throws", async () => {
    const onInApp = vi.fn().mockRejectedValue(new Error("toast failed"));

    renderHook(() => useReminderDelivery({ enabled: true, onInApp }));

    await flushHook();

    expect(settleReminderFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        fence_term: "fence-1",
        task_id: "task-1",
        claim_attempt: 1,
        error: "channel_failed",
      }),
    );
    expect(settleReminderDelivered).not.toHaveBeenCalled();
  });

  it("renews the lease on the 30s timer", async () => {
    renewReminderLease.mockResolvedValue({
      fence_term: "fence-2",
      expires_at: "2026-07-23T10:32:00Z",
      updated_at: "2026-07-23T10:30:30Z",
    });
    claimDueReminders.mockResolvedValue({ reminders: [] });

    renderHook(() => useReminderDelivery({ enabled: true, onInApp: vi.fn() }));

    await flushHook();

    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(renewReminderLease).toHaveBeenCalledWith({
      fence_term: "fence-1",
      lease_secs: 90,
    });
  });

  it("new owner sweeps owner-lost with live fence before reclaim and settle", async () => {
    const order: string[] = [];
    acquireReminderLease.mockResolvedValue({
      fence_term: "fence-new",
      expires_at: "2026-07-23T10:31:30Z",
      updated_at: "2026-07-23T10:30:00Z",
    });
    markOwnerLostReminders.mockImplementation(async (body: { fence_term: string }) => {
      order.push(`sweep:${body.fence_term}`);
      return { marked: 1 };
    });
    claimDueReminders.mockImplementation(async (body: { fence_term: string }) => {
      order.push(`claim:${body.fence_term}`);
      return {
        reminders: [
          {
            task_id: "task-1",
            remind_at: "2026-07-23T10:29:00Z",
            claim_term: body.fence_term,
            claim_attempt: 2,
            claim_expires_at: "2026-07-23T10:31:30Z",
          },
        ],
      };
    });
    settleReminderDelivered.mockImplementation(async () => {
      order.push("settle");
    });
    const onInApp = vi.fn().mockResolvedValue(undefined);

    renderHook(() => useReminderDelivery({ enabled: true, onInApp }));
    await flushHook();

    expect(order).toEqual(["sweep:fence-new", "claim:fence-new", "settle"]);
    expect(markOwnerLostReminders).toHaveBeenCalledWith({ fence_term: "fence-new" });
    expect(settleReminderDelivered).toHaveBeenCalledWith(
      expect.objectContaining({
        fence_term: "fence-new",
        task_id: "task-1",
        claim_attempt: 2,
        channel: "in_app",
      }),
    );
  });

  it("on structured fence conflict reacquires and sweeps with the fresh fence", async () => {
    acquireReminderLease
      .mockResolvedValueOnce({
        fence_term: "fence-stale",
        expires_at: "2026-07-23T10:31:30Z",
        updated_at: "2026-07-23T10:30:00Z",
      })
      .mockResolvedValueOnce({
        fence_term: "fence-fresh",
        expires_at: "2026-07-23T10:32:00Z",
        updated_at: "2026-07-23T10:30:30Z",
      });

    markOwnerLostReminders.mockRejectedValueOnce(conflictError()).mockResolvedValue({ marked: 0 });
    claimDueReminders.mockResolvedValue({ reminders: [] });

    renderHook(() => useReminderDelivery({ enabled: true, onInApp: vi.fn() }));
    await flushHook();

    expect(acquireReminderLease).toHaveBeenCalledTimes(2);
    expect(markOwnerLostReminders).toHaveBeenNthCalledWith(1, { fence_term: "fence-stale" });
    expect(markOwnerLostReminders).toHaveBeenNthCalledWith(2, { fence_term: "fence-fresh" });
    // Stale fence must never be used to claim after conflict.
    expect(claimDueReminders).toHaveBeenCalledWith({
      fence_term: "fence-fresh",
      limit: 20,
    });
    expect(claimDueReminders).not.toHaveBeenCalledWith(
      expect.objectContaining({ fence_term: "fence-stale" }),
    );
  });

  it("does not treat plain Error messages as fence conflicts", async () => {
    markOwnerLostReminders.mockResolvedValue({ marked: 0 });
    claimDueReminders.mockRejectedValue(new Error("owner fence lease stale network blip"));

    renderHook(() => useReminderDelivery({ enabled: true, onInApp: vi.fn() }));
    await flushHook();

    expect(acquireReminderLease).toHaveBeenCalledTimes(1);
    expect(markOwnerLostReminders).toHaveBeenCalledTimes(1);
  });
});
