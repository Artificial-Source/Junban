import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../src/core/types.js";
import type { ReminderOccurrenceRow } from "../../../src/storage/interface.js";

const state = vi.hoisted(() => ({
  tauri: false,
  heartbeatHandlers: new Set<(payload: { sequence: number; emittedAtMs: number }) => void>(),
  acquire: vi.fn(),
  renew: vi.fn(),
  release: vi.fn(),
  claim: vi.fn(),
  delivered: vi.fn(),
  failed: vi.fn(),
  getTask: vi.fn(),
  nativeStatus: vi.fn(),
  nativeDeliver: vi.fn(),
  diagnostic: vi.fn(),
}));

vi.mock("../../../src/utils/tauri.js", () => ({ isTauri: () => state.tauri }));
vi.mock("../../../src/utils/diagnostics.js", () => ({
  recordDiagnostic: (...args: unknown[]) => state.diagnostic(...args),
}));
vi.mock("../../../src/ui/api/reminders.js", () => ({
  acquireReminderOwner: (...args: unknown[]) => state.acquire(...args),
  renewReminderOwner: (...args: unknown[]) => state.renew(...args),
  releaseReminderOwner: (...args: unknown[]) => state.release(...args),
  claimDueReminders: (...args: unknown[]) => state.claim(...args),
  markReminderDelivered: (...args: unknown[]) => state.delivered(...args),
  markReminderFailed: (...args: unknown[]) => state.failed(...args),
}));
vi.mock("../../../src/ui/api/tasks.js", () => ({
  getTask: (...args: unknown[]) => state.getTask(...args),
}));
vi.mock("../../../src/ui/native-reminders.js", () => ({
  getNativeNotificationStatus: (...args: unknown[]) => state.nativeStatus(...args),
  deliverNativeReminder: (...args: unknown[]) => state.nativeDeliver(...args),
  listenForNativeReminderHeartbeats: vi.fn(
    async (handler: (payload: { sequence: number; emittedAtMs: number }) => void) => {
      state.heartbeatHandlers.add(handler);
      return () => state.heartbeatHandlers.delete(handler);
    },
  ),
}));

import {
  REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS,
  useReminders,
  type ReminderDeliverySettings,
} from "../../../src/ui/hooks/useReminders.js";

function occurrence(overrides: Partial<ReminderOccurrenceRow> = {}): ReminderOccurrenceRow {
  return {
    id: "task-1@2026-07-13T12:00:00.000Z",
    taskId: "task-1",
    scheduledAt: "2026-07-13T12:00:00.000Z",
    status: "claimed",
    claimOwner: "owner",
    claimExpiresAt: "2026-07-13T12:01:30.000Z",
    attempts: 1,
    nextAttemptAt: "2026-07-13T12:00:00.000Z",
    deliveredAt: null,
    deliveredChannel: null,
    lastError: null,
    createdAt: "2026-07-13T12:00:00.000Z",
    updatedAt: "2026-07-13T12:00:00.000Z",
    ...overrides,
  };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    title: "Prepare agenda",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: "2026-07-13T12:00:00.000Z",
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-07-13T11:00:00.000Z",
    updatedAt: "2026-07-13T11:00:00.000Z",
    ...overrides,
  };
}

function lease(ownerId: string) {
  return {
    scope: "global" as const,
    ownerId,
    expiresAt: new Date(Date.now() + 90_000).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
  });
}

function renderWorker(
  settings: ReminderDeliverySettings = { system: false, toast: false, sound: false },
) {
  const onToast = vi.fn();
  const onSound = vi.fn();
  const onFeedback = vi.fn();
  const result = renderHook(() =>
    useReminders({ settings, onToast, onSound, onFeedback, enabled: true }),
  );
  return { ...result, onToast, onSound, onFeedback };
}

function installWebNotification(permission: NotificationPermission) {
  const constructor = vi.fn();
  Object.defineProperty(constructor, "permission", { configurable: true, value: permission });
  Object.defineProperty(globalThis, "Notification", {
    configurable: true,
    value: constructor,
  });
  return constructor;
}

describe("useReminders durable owner worker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-13T12:00:00.000Z"));
    state.tauri = false;
    state.heartbeatHandlers.clear();
    state.acquire.mockReset().mockImplementation(async (ownerId: string) => ({
      acquired: true,
      lease: lease(ownerId),
    }));
    state.renew.mockReset().mockImplementation(async (ownerId: string) => ({
      acquired: true,
      lease: lease(ownerId),
    }));
    state.release.mockReset().mockResolvedValue({ released: true });
    state.claim.mockReset().mockResolvedValue([]);
    state.delivered.mockReset().mockResolvedValue(occurrence({ status: "delivered" }));
    state.failed.mockReset().mockResolvedValue(occurrence({ status: "pending" }));
    state.getTask.mockReset().mockResolvedValue(task());
    state.nativeStatus.mockReset().mockResolvedValue({
      available: true,
      permission: "granted",
      externalSuppressionDetectable: false,
      windowsInstalledAppRequired: false,
    });
    state.nativeDeliver.mockReset().mockResolvedValue(undefined);
    state.diagnostic.mockReset();
    installWebNotification("default");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("elects one tab, renews it, then fails over after release", async () => {
    let owner: string | null = null;
    state.acquire.mockImplementation(async (ownerId: string) => {
      if (owner === null) owner = ownerId;
      return { acquired: owner === ownerId, lease: owner ? lease(owner) : null };
    });
    state.renew.mockImplementation(async (ownerId: string) => ({
      acquired: owner === ownerId,
      lease: owner === ownerId ? lease(ownerId) : owner ? lease(owner) : null,
    }));
    state.release.mockImplementation(async (ownerId: string) => {
      if (owner === ownerId) owner = null;
      return { released: true };
    });

    const first = renderWorker();
    const second = renderWorker();
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(1);
    const firstOwner = state.claim.mock.calls[0][0] as string;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    expect(state.renew).toHaveBeenCalledWith(firstOwner, expect.any(String));

    first.unmount();
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    await flush();

    const claimedOwners = state.claim.mock.calls.map((call) => call[0] as string);
    expect(new Set(claimedOwners).size).toBe(2);
    second.unmount();
  });

  it("stops stale claim completion as soon as renewal reports owner loss", async () => {
    const pending = deferred<ReminderOccurrenceRow[]>();
    state.claim.mockReturnValueOnce(pending.promise);
    state.renew.mockImplementationOnce(async () => ({ acquired: false, lease: null }));
    const { onToast } = renderWorker({ system: false, toast: true, sound: false });
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    pending.resolve([occurrence()]);
    await flush();

    expect(onToast).not.toHaveBeenCalled();
    expect(state.delivered).not.toHaveBeenCalled();
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("coalesces duplicate native ticks without overlapping claims", async () => {
    const pending = deferred<ReminderOccurrenceRow[]>();
    let activeClaims = 0;
    let maximumClaims = 0;
    state.claim
      .mockImplementationOnce(async () => {
        activeClaims += 1;
        maximumClaims = Math.max(maximumClaims, activeClaims);
        const result = await pending.promise;
        activeClaims -= 1;
        return result;
      })
      .mockImplementation(async () => {
        activeClaims += 1;
        maximumClaims = Math.max(maximumClaims, activeClaims);
        activeClaims -= 1;
        return [];
      });

    renderWorker();
    await flush();
    for (const handler of state.heartbeatHandlers) {
      handler({ sequence: 1, emittedAtMs: Date.now() });
      handler({ sequence: 2, emittedAtMs: Date.now() });
      handler({ sequence: 3, emittedAtMs: Date.now() });
    }
    window.dispatchEvent(new Event("online"));
    expect(state.claim).toHaveBeenCalledTimes(1);

    pending.resolve([]);
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(2);
    expect(maximumClaims).toBe(1);
  });

  it("uses native heartbeat while hidden and catches due work after a sleep-sized time jump", async () => {
    state.tauri = true;
    state.claim.mockResolvedValueOnce([]).mockResolvedValueOnce([occurrence()]);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    renderWorker({ system: false, toast: true, sound: false });
    await flush();

    vi.setSystemTime(new Date("2026-07-13T14:00:00.000Z"));
    for (const handler of state.heartbeatHandlers) {
      handler({ sequence: 100, emittedAtMs: Date.now() });
    }
    await flush();

    expect(state.claim).toHaveBeenCalledTimes(2);
    expect(state.delivered).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "toast",
      expect.any(String),
    );
  });

  it("falls back accessibly when web notification permission is denied", async () => {
    installWebNotification("denied");
    state.claim.mockResolvedValueOnce([occurrence()]);
    const { onToast, onSound } = renderWorker({ system: true, toast: true, sound: true });
    await flush();

    expect(onToast).toHaveBeenCalledWith({ id: "task-1", title: "Prepare agenda" });
    expect(onSound).toHaveBeenCalledTimes(1);
    expect(state.delivered).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "toast+sound",
      expect.any(String),
    );
    expect(state.failed).not.toHaveBeenCalled();
  });

  it.each([
    [{ system: false, toast: false, sound: false }, "suppressed"],
    [{ system: false, toast: true, sound: false }, "toast"],
    [{ system: false, toast: false, sound: true }, "sound"],
  ] as Array<[ReminderDeliverySettings, string]>)(
    "records enabled setting channels %#",
    async (settings, expectedChannel) => {
      state.claim.mockResolvedValueOnce([occurrence()]);
      renderWorker(settings);
      await flush();
      expect(state.delivered).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expectedChannel,
        expect.any(String),
      );
    },
  );

  it("uses a granted web notification as the web system channel", async () => {
    const WebNotification = installWebNotification("granted");
    state.claim.mockResolvedValueOnce([occurrence()]);
    renderWorker({ system: true, toast: false, sound: false });
    await flush();

    expect(WebNotification).toHaveBeenCalledWith("Junban Reminder", {
      body: "Prepare agenda",
    });
    expect(state.delivered).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "web",
      expect.any(String),
    );
  });

  it("uses native delivery as Tauri primary and retries a native exception", async () => {
    state.tauri = true;
    state.claim.mockResolvedValueOnce([occurrence()]);
    state.nativeDeliver.mockRejectedValueOnce(new Error("native unavailable"));
    const { onToast, onFeedback } = renderWorker({ system: true, toast: true, sound: true });
    await flush();

    expect(state.nativeDeliver).toHaveBeenCalledWith({
      occurrenceId: "task-1@2026-07-13T12:00:00.000Z",
      taskId: "task-1",
      title: "Prepare agenda",
    });
    expect(onToast).not.toHaveBeenCalled();
    expect(state.failed).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "notification channel failed",
      expect.any(String),
    );
    expect(state.delivered).not.toHaveBeenCalled();
    expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining("retry"));
  });

  it.each([
    task({ remindAt: "2026-07-13T13:00:00.000Z" }),
    task({ status: "completed", completedAt: "2026-07-13T11:59:00.000Z" }),
  ])("cancels an edited or completed stale occurrence before channels run", async (staleTask) => {
    state.claim.mockResolvedValueOnce([occurrence()]);
    state.getTask.mockResolvedValueOnce(staleTask);
    const { onToast, onSound } = renderWorker({ system: false, toast: true, sound: true });
    await flush();

    expect(onToast).not.toHaveBeenCalled();
    expect(onSound).not.toHaveBeenCalled();
    expect(state.failed).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "stale reminder occurrence",
      expect.any(String),
    );
    expect(state.delivered).not.toHaveBeenCalled();
  });

  it("ignores a claim that resolves after unmount and releases best effort", async () => {
    const pending = deferred<ReminderOccurrenceRow[]>();
    state.claim.mockReturnValueOnce(pending.promise);
    const { unmount, onToast } = renderWorker({ system: false, toast: true, sound: false });
    await flush();
    unmount();
    pending.resolve([occurrence()]);
    await flush();

    expect(state.release).toHaveBeenCalledWith(expect.any(String), expect.any(String));
    expect(onToast).not.toHaveBeenCalled();
    expect(state.delivered).not.toHaveBeenCalled();
  });
});
