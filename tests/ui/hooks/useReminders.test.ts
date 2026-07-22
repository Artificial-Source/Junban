import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REMINDER_OWNER_LEASE_DURATION_MS,
  ReminderDeliveryService,
} from "../../../src/core/reminder-delivery.js";
import type { Task } from "../../../src/core/types.js";
import { MarkdownBackend } from "../../../src/storage/markdown-backend.js";
import type { ReminderOccurrenceRow } from "../../../src/storage/interface.js";
import { parseOperationIdentity } from "../../../src/utils/ids.js";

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
  reminderLeaseMonotonicDeadline,
  useReminders,
  type ReminderDeliverySettings,
} from "../../../src/ui/hooks/useReminders.js";
import {
  RENDERER_SHUTDOWN_CANCELLATION_EVENT,
  RENDERER_SHUTDOWN_PREPARATION_EVENT,
  type RendererShutdownPreparationDetail,
} from "../../../src/ui/native-lifecycle.js";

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

function lease(ownerId: string, serverNow = Date.now()) {
  return {
    scope: "global" as const,
    ownerId,
    expiresAt: new Date(serverNow + 90_000).toISOString(),
    createdAt: new Date(serverNow).toISOString(),
    updatedAt: new Date(serverNow).toISOString(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const backendDirectories: string[] = [];

function realReminderBackend(clock: () => Date): {
  storage: MarkdownBackend;
  service: ReminderDeliveryService;
} {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-ui-reminder-"));
  backendDirectories.push(directory);
  const storage = new MarkdownBackend(directory);
  storage.initialize();
  return { storage, service: new ReminderDeliveryService(storage, { now: clock }) };
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 16; index += 1) await Promise.resolve();
  });
}

function renderWorker(
  settings: ReminderDeliverySettings = { system: false, toast: false, sound: false },
  callbacks: {
    onToast?: ReturnType<typeof vi.fn>;
    onSound?: ReturnType<typeof vi.fn>;
    onFeedback?: ReturnType<typeof vi.fn>;
    refreshSettings?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const onToast = callbacks.onToast ?? vi.fn();
  const onSound = callbacks.onSound ?? vi.fn();
  const onFeedback = callbacks.onFeedback ?? vi.fn();
  const refreshSettings = callbacks.refreshSettings ?? vi.fn(async () => settings);
  const result = renderHook(() =>
    useReminders({ refreshSettings, onToast, onSound, onFeedback, enabled: true }),
  );
  return { ...result, onToast, onSound, onFeedback, refreshSettings };
}

async function dispatchLifecycleJoin(eventName: string): Promise<void> {
  const pending: Promise<unknown>[] = [];
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent<RendererShutdownPreparationDetail>(eventName, {
        detail: {
          action: "restart",
          waitUntil: (promise) => pending.push(Promise.resolve(promise)),
        },
      }),
    );
    await Promise.all(pending);
  });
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

describe("useReminders durable owner worker", { timeout: 15_000 }, () => {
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
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    installWebNotification("default");
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const directory of backendDirectories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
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

  it("requires another acquisition when a resume signal crosses an in-flight response", async () => {
    const staleAcquire = deferred<{ acquired: boolean; lease: ReturnType<typeof lease> }>();
    state.acquire
      .mockReturnValueOnce(staleAcquire.promise)
      .mockImplementation(async (ownerId: string) => ({ acquired: true, lease: lease(ownerId) }));
    renderWorker();
    await flush();
    expect(state.acquire).toHaveBeenCalledTimes(1);
    const staleKey = state.acquire.mock.calls[0][1] as string;

    window.dispatchEvent(new Event("pageshow"));
    staleAcquire.resolve({
      acquired: true,
      lease: lease(state.acquire.mock.calls[0][0] as string),
    });
    await flush();

    expect(state.acquire).toHaveBeenCalledTimes(2);
    expect(state.acquire.mock.calls[1][1]).not.toBe(staleKey);
    expect(state.claim).toHaveBeenCalledTimes(1);
    expect(state.acquire.mock.invocationCallOrder[1]).toBeLessThan(
      state.claim.mock.invocationCallOrder[0],
    );
  });

  it("rejects a pre-sleep acquisition response until a fresh backend acquisition succeeds", async () => {
    let backendNow = Date.now();
    const clock = () => new Date(backendNow);
    const { storage, service } = realReminderBackend(clock);
    const secondOwner = new ReminderDeliveryService(storage, { now: clock });
    const staleAcquire = deferred<{ acquired: boolean; lease: ReturnType<typeof lease> | null }>();
    const authoritativeAcquire = deferred<{
      acquired: boolean;
      lease: ReturnType<typeof lease> | null;
    }>();
    let staleResult: ReturnType<typeof service.acquireOwner> | null = null;
    let authoritativeResult: ReturnType<typeof service.acquireOwner> | null = null;
    vi.spyOn(performance, "now").mockReturnValue(42);
    state.acquire
      .mockImplementationOnce((ownerId: string) => {
        staleResult = service.acquireOwner(ownerId);
        return staleAcquire.promise;
      })
      .mockImplementationOnce((ownerId: string) => {
        authoritativeResult = service.acquireOwner(ownerId);
        return authoritativeAcquire.promise;
      });
    state.claim.mockResolvedValueOnce([occurrence()]);

    const { onToast } = renderWorker({ system: false, toast: true, sound: false });
    await flush();
    expect(staleResult?.acquired).toBe(true);
    expect(state.acquire).toHaveBeenCalledTimes(1);

    backendNow += REMINDER_OWNER_LEASE_DURATION_MS + 1;
    vi.setSystemTime(backendNow);
    expect(secondOwner.acquireOwner("second-renderer").acquired).toBe(true);
    staleAcquire.resolve(staleResult!);
    await flush();

    expect(state.acquire).toHaveBeenCalledTimes(1);
    expect(state.claim).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
    expect(state.delivered).not.toHaveBeenCalled();

    expect(secondOwner.releaseOwner("second-renderer").released).toBe(true);
    window.dispatchEvent(new Event("pageshow"));
    await flush();
    expect(state.acquire).toHaveBeenCalledTimes(2);
    expect(authoritativeResult?.acquired).toBe(true);
    expect(state.claim).not.toHaveBeenCalled();

    authoritativeAcquire.resolve(authoritativeResult!);
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledTimes(1);
  });

  it("rejects an acquisition response when the request-local wall clock moved backward", async () => {
    const pendingAcquire = deferred<{
      acquired: boolean;
      lease: ReturnType<typeof lease> | null;
    }>();
    vi.spyOn(performance, "now").mockReturnValue(42);
    state.acquire.mockReturnValueOnce(pendingAcquire.promise);
    renderWorker();
    await flush();

    const ownerId = state.acquire.mock.calls[0][0] as string;
    vi.setSystemTime(Date.now() - 1);
    pendingAcquire.resolve({
      acquired: true,
      lease: lease(ownerId, Date.parse("2040-01-01T00:00:00Z")),
    });
    await flush();

    expect(state.acquire).toHaveBeenCalledTimes(1);
    expect(state.claim).not.toHaveBeenCalled();
  });

  it("rejects a pre-sleep renewal response after takeover and reacquires authoritatively", async () => {
    let backendNow = Date.now();
    const clock = () => new Date(backendNow);
    const { storage, service } = realReminderBackend(clock);
    const secondOwner = new ReminderDeliveryService(storage, { now: clock });
    const staleRenew = deferred<{ acquired: boolean; lease: ReturnType<typeof lease> | null }>();
    const authoritativeAcquire = deferred<{
      acquired: boolean;
      lease: ReturnType<typeof lease> | null;
    }>();
    let renewalResult: ReturnType<typeof service.renewOwner> | null = null;
    let authoritativeResult: ReturnType<typeof service.acquireOwner> | null = null;
    let acquisitionCount = 0;
    vi.spyOn(performance, "now").mockReturnValue(42);
    state.acquire.mockImplementation((ownerId: string) => {
      acquisitionCount += 1;
      const result = service.acquireOwner(ownerId);
      if (acquisitionCount === 1) return Promise.resolve(result);
      authoritativeResult = result;
      return authoritativeAcquire.promise;
    });
    state.renew.mockImplementationOnce((ownerId: string) => {
      renewalResult = service.renewOwner(ownerId);
      return staleRenew.promise;
    });
    state.claim.mockResolvedValue([]);

    const { onToast } = renderWorker({ system: false, toast: true, sound: false });
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(1);

    backendNow += REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    expect(renewalResult?.acquired).toBe(true);
    const staleRenewalKey = state.renew.mock.calls[0][1] as string;

    backendNow += REMINDER_OWNER_LEASE_DURATION_MS + 1;
    vi.setSystemTime(backendNow);
    expect(secondOwner.acquireOwner("second-renderer").acquired).toBe(true);
    const claimsBeforeStaleResponse = state.claim.mock.calls.length;
    state.claim.mockResolvedValueOnce([occurrence()]);
    staleRenew.resolve(renewalResult!);
    await flush();

    expect(state.acquire).toHaveBeenCalledTimes(1);
    expect(state.claim).toHaveBeenCalledTimes(claimsBeforeStaleResponse);
    expect(onToast).not.toHaveBeenCalled();
    expect(state.delivered).not.toHaveBeenCalled();

    expect(secondOwner.releaseOwner("second-renderer").released).toBe(true);
    window.dispatchEvent(new Event("pageshow"));
    await flush();
    expect(state.acquire).toHaveBeenCalledTimes(2);
    expect(authoritativeResult?.acquired).toBe(true);
    expect(state.claim).toHaveBeenCalledTimes(claimsBeforeStaleResponse);

    authoritativeAcquire.resolve(authoritativeResult!);
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(claimsBeforeStaleResponse + 1);
    expect(onToast).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    expect(state.renew).toHaveBeenCalledTimes(2);
    expect(state.renew.mock.calls[1][1]).not.toBe(staleRenewalKey);
  });

  it("does not revive an expired local generation from a legitimate renewal response", async () => {
    let backendNow = Date.now();
    const clock = () => new Date(backendNow);
    const { service } = realReminderBackend(clock);
    const pendingRenewal = deferred<{
      acquired: boolean;
      lease: ReturnType<typeof lease> | null;
    }>();
    const authoritativeAcquire = deferred<{
      acquired: boolean;
      lease: ReturnType<typeof lease> | null;
    }>();
    let renewalResult: ReturnType<typeof service.renewOwner> | null = null;
    let authoritativeResult: ReturnType<typeof service.acquireOwner> | null = null;
    let acquisitionCount = 0;
    vi.spyOn(performance, "now").mockReturnValue(42);
    state.acquire.mockImplementation((ownerId: string) => {
      acquisitionCount += 1;
      const result = service.acquireOwner(ownerId);
      if (acquisitionCount === 1) return Promise.resolve(result);
      authoritativeResult = result;
      return authoritativeAcquire.promise;
    });
    state.renew.mockImplementationOnce((ownerId: string) => {
      renewalResult = service.renewOwner(ownerId);
      return pendingRenewal.promise;
    });
    state.claim.mockResolvedValue([]);

    const { onToast } = renderWorker({ system: false, toast: true, sound: false });
    await flush();

    backendNow += REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    expect(renewalResult?.acquired).toBe(true);

    backendNow += REMINDER_OWNER_LEASE_DURATION_MS - REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS + 1;
    vi.setSystemTime(backendNow);
    expect(Date.parse(renewalResult!.lease!.expiresAt)).toBeGreaterThan(backendNow);
    const claimsBeforeRenewalResponse = state.claim.mock.calls.length;
    state.claim.mockResolvedValueOnce([occurrence()]);
    pendingRenewal.resolve(renewalResult!);
    await flush();

    expect(state.claim).toHaveBeenCalledTimes(claimsBeforeRenewalResponse);
    expect(onToast).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("pageshow"));
    await flush();
    expect(state.acquire).toHaveBeenCalledTimes(2);
    expect(authoritativeResult?.acquired).toBe(true);
    expect(state.claim).toHaveBeenCalledTimes(claimsBeforeRenewalResponse);

    authoritativeAcquire.resolve(authoritativeResult!);
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(claimsBeforeRenewalResponse + 1);
    expect(onToast).toHaveBeenCalledTimes(1);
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

  it("revalidates after sleep when monotonic time is frozen and a backend owner took over", async () => {
    state.tauri = true;
    let backendNow = Date.now();
    const clock = () => new Date(backendNow);
    const { storage, service } = realReminderBackend(clock);
    const secondOwner = new ReminderDeliveryService(storage, { now: clock });
    vi.spyOn(performance, "now").mockReturnValue(42);
    state.acquire.mockImplementation(async (ownerId: string) => service.acquireOwner(ownerId));
    state.renew.mockImplementation(async (ownerId: string) => service.renewOwner(ownerId));
    state.release.mockImplementation(async (ownerId: string) => service.releaseOwner(ownerId));
    state.claim.mockResolvedValueOnce([occurrence()]);
    const taskRead = deferred<Task>();
    state.getTask.mockReturnValueOnce(taskRead.promise);

    const { onToast } = renderWorker({ system: false, toast: true, sound: false });
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(1);
    expect(state.getTask).toHaveBeenCalledTimes(1);

    backendNow += REMINDER_OWNER_LEASE_DURATION_MS;
    expect(secondOwner.acquireOwner("second-renderer").acquired).toBe(true);
    vi.setSystemTime(backendNow);
    taskRead.resolve(task());
    await flush();
    expect(state.renew).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
    expect(state.delivered).not.toHaveBeenCalled();

    for (const handler of state.heartbeatHandlers) {
      handler({ sequence: 101, emittedAtMs: backendNow });
    }
    await flush();

    expect(performance.now()).toBe(42);
    expect(state.acquire).toHaveBeenCalledTimes(2);
    expect(state.claim).toHaveBeenCalledTimes(1);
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

  it("uses a fresh persisted snapshot for each batch and honors an external client disable", async () => {
    let persisted = { system: false, toast: true, sound: false };
    const refreshSettings = vi.fn(async () => ({ ...persisted }));
    state.claim.mockResolvedValueOnce([]).mockResolvedValueOnce([occurrence()]);
    const { onToast } = renderWorker(persisted, { refreshSettings });
    await flush();

    persisted = { system: false, toast: false, sound: false };
    window.dispatchEvent(new Event("online"));
    await flush();

    expect(refreshSettings).toHaveBeenCalledTimes(2);
    expect(onToast).not.toHaveBeenCalled();
    expect(state.delivered).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "suppressed",
      expect.any(String),
    );
  });

  it("pauses before ownership and claims when the persisted settings refresh fails", async () => {
    const refreshSettings = vi
      .fn()
      .mockRejectedValueOnce(new Error("settings unavailable"))
      .mockResolvedValue({ system: false, toast: false, sound: false });
    renderWorker({ system: false, toast: false, sound: false }, { refreshSettings });
    await flush();
    expect(state.acquire).not.toHaveBeenCalled();
    expect(state.claim).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("online"));
    await flush();
    expect(state.acquire).toHaveBeenCalledTimes(1);
    expect(state.claim).toHaveBeenCalledTimes(1);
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

  it("isolates native failure and acknowledges the successful toast and sound channels", async () => {
    state.tauri = true;
    state.claim.mockResolvedValueOnce([occurrence()]);
    state.nativeDeliver.mockRejectedValueOnce(new Error("native unavailable"));
    const { onToast, onSound } = renderWorker({ system: true, toast: true, sound: true });
    await flush();

    expect(state.nativeDeliver).toHaveBeenCalledWith({
      occurrenceId: "task-1@2026-07-13T12:00:00.000Z",
      taskId: "task-1",
      title: "Prepare agenda",
    });
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onSound).toHaveBeenCalledTimes(1);
    expect(state.delivered).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "toast+sound",
      expect.any(String),
    );
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("does not start the owner worker until its authoritative settings gate opens", async () => {
    const onToast = vi.fn();
    const onSound = vi.fn();
    const { rerender } = renderHook(
      ({ enabled }) =>
        useReminders({
          refreshSettings: async () => ({ system: false, toast: true, sound: false }),
          onToast,
          onSound,
          enabled,
        }),
      { initialProps: { enabled: false } },
    );
    await flush();
    expect(state.acquire).not.toHaveBeenCalled();
    expect(state.claim).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await flush();
    expect(state.acquire).toHaveBeenCalledTimes(1);
    expect(state.claim).toHaveBeenCalledTimes(1);
  });

  it("derives lease validity only from server TTL under positive and negative wall-clock skew", async () => {
    const startedAt = performance.now();
    expect(
      reminderLeaseMonotonicDeadline(lease("owner", Date.parse("2040-01-01T00:00:00Z")), startedAt),
    ).toBe(startedAt + 90_000);
    expect(
      reminderLeaseMonotonicDeadline(lease("owner", Date.parse("2000-01-01T00:00:00Z")), startedAt),
    ).toBe(startedAt + 90_000);

    state.acquire.mockImplementationOnce(async (ownerId: string) => ({
      acquired: true,
      lease: lease(ownerId, Date.parse("2000-01-01T00:00:00Z")),
    }));
    renderWorker();
    await flush();
    expect(state.claim).toHaveBeenCalledTimes(1);
  });

  it("does not report sound-only success when awaitable playback rejects", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]);
    const onSound = vi.fn().mockRejectedValue(new Error("AudioContext blocked"));
    renderWorker({ system: false, toast: false, sound: true }, { onSound });
    await flush();

    expect(onSound).toHaveBeenCalledTimes(1);
    expect(state.delivered).not.toHaveBeenCalled();
    expect(state.failed).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "all enabled notification channels failed",
      expect.any(String),
    );
  });

  it("acknowledges toast delivery after enqueue acceptance without a user-action dependency", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]);
    const enqueueAcceptance = deferred<void>();
    const onToast = vi.fn(() => enqueueAcceptance.promise);
    renderWorker({ system: false, toast: true, sound: false }, { onToast });
    await flush();

    expect(onToast).toHaveBeenCalledTimes(1);
    expect(state.delivered).not.toHaveBeenCalled();

    enqueueAcceptance.resolve();
    await flush();

    expect(state.delivered).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "toast",
      expect.any(String),
    );
  });

  it("acknowledges a successful toast even when sound playback rejects", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]);
    const onSound = vi.fn().mockRejectedValue(new Error("AudioContext blocked"));
    const { onToast } = renderWorker({ system: false, toast: true, sound: true }, { onSound });
    await flush();

    expect(onToast).toHaveBeenCalledTimes(1);
    expect(state.delivered).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "toast",
      expect.any(String),
    );
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("rechecks ownership after native status and never invokes native delivery after lease loss", async () => {
    state.tauri = true;
    const status = deferred<Awaited<ReturnType<typeof state.nativeStatus>>>();
    state.claim.mockResolvedValueOnce([occurrence()]);
    state.nativeStatus.mockReturnValueOnce(status.promise);
    state.renew.mockResolvedValueOnce({ acquired: false, lease: null });
    renderWorker({ system: true, toast: false, sound: false });
    await flush();
    expect(state.nativeStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    status.resolve({
      available: true,
      permission: "granted",
      externalSuppressionDetectable: false,
      windowsInstalledAppRequired: false,
    });
    await flush();

    expect(state.nativeDeliver).not.toHaveBeenCalled();
    expect(state.delivered).not.toHaveBeenCalled();
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("never starts native delivery when status resolves after unmount", async () => {
    state.tauri = true;
    const status = deferred<Awaited<ReturnType<typeof state.nativeStatus>>>();
    state.claim.mockResolvedValueOnce([occurrence()]);
    state.nativeStatus.mockReturnValueOnce(status.promise);
    const { unmount } = renderWorker({ system: true, toast: false, sound: false });
    await flush();
    unmount();

    status.resolve({
      available: true,
      permission: "granted",
      externalSuppressionDetectable: false,
      windowsInstalledAppRequired: false,
    });
    await flush();

    expect(state.nativeDeliver).not.toHaveBeenCalled();
    expect(state.delivered).not.toHaveBeenCalled();
  });

  it("uses canonical operation identities for every reminder mutation", async () => {
    state.claim
      .mockResolvedValueOnce([occurrence({ id: "delivered-occurrence" })])
      .mockResolvedValueOnce([occurrence({ id: "failed-occurrence" })]);
    const onToast = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("toast unavailable"));
    const { unmount } = renderWorker({ system: false, toast: true, sound: false }, { onToast });
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    await flush();
    unmount();
    await flush();

    const identities = [
      state.acquire.mock.calls[0][1],
      state.renew.mock.calls[0][1],
      state.release.mock.calls[0][1],
      state.claim.mock.calls[0][1],
      state.delivered.mock.calls[0][3],
      state.failed.mock.calls[0][3],
    ];
    expect(identities).toHaveLength(6);
    expect(
      identities.every((identity) => parseOperationIdentity(identity as string) !== null),
    ).toBe(true);
  });

  it("retries an ambiguous acquisition with the same key and rotates after a response", async () => {
    state.acquire
      .mockRejectedValueOnce(new Error("response lost"))
      .mockImplementation(async (ownerId: string) => ({ acquired: true, lease: lease(ownerId) }));
    state.renew.mockResolvedValueOnce({ acquired: false, lease: null });
    renderWorker();
    await flush();
    const firstKey = state.acquire.mock.calls[0][1] as string;

    window.dispatchEvent(new Event("online"));
    await flush();
    expect(state.acquire.mock.calls[1][1]).toBe(firstKey);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    window.dispatchEvent(new Event("online"));
    await flush();
    expect(state.acquire.mock.calls[2][1]).not.toBe(firstKey);
  });

  it("retries an ambiguous renewal with the same key and rotates after a response", async () => {
    state.renew
      .mockRejectedValueOnce(new Error("response lost"))
      .mockImplementation(async (ownerId: string) => ({ acquired: true, lease: lease(ownerId) }));
    renderWorker();
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    const firstKey = state.renew.mock.calls[0][1] as string;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    expect(state.renew.mock.calls[1][1]).toBe(firstKey);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS);
    });
    expect(state.renew.mock.calls[2][1]).not.toBe(firstKey);
  });

  it("retries an ambiguous claim with the same logical key and rotates only after a response", async () => {
    state.claim.mockRejectedValueOnce(new Error("response lost")).mockResolvedValue([]);
    renderWorker();
    await flush();
    const firstKey = state.claim.mock.calls[0][1] as string;

    window.dispatchEvent(new Event("online"));
    await flush();
    expect(state.claim.mock.calls[1][1]).toBe(firstKey);

    window.dispatchEvent(new Event("online"));
    await flush();
    expect(state.claim.mock.calls[2][1]).not.toBe(firstKey);
  });

  it("retains a malformed delivery success as ambiguous without repeating accepted channels", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]).mockResolvedValue([]);
    state.delivered
      .mockRejectedValueOnce(new Error("Reminder occurrence returned an invalid result"))
      .mockResolvedValue(occurrence({ status: "delivered" }));
    const { onToast, onSound } = renderWorker({ system: false, toast: true, sound: true });
    await flush();
    const acknowledgementKey = state.delivered.mock.calls[0][3] as string;

    window.dispatchEvent(new Event("online"));
    await flush();

    expect(state.delivered).toHaveBeenCalledTimes(2);
    expect(state.delivered.mock.calls[1][3]).toBe(acknowledgementKey);
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onSound).toHaveBeenCalledTimes(1);
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("retains a malformed failure success as ambiguous without re-running channels", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]).mockResolvedValue([]);
    state.failed
      .mockRejectedValueOnce(new Error("Reminder occurrence returned an invalid result"))
      .mockResolvedValue(occurrence({ status: "pending" }));
    const onToast = vi.fn().mockRejectedValue(new Error("toast unavailable"));
    renderWorker({ system: false, toast: true, sound: false }, { onToast });
    await flush();
    const acknowledgementKey = state.failed.mock.calls[0][3] as string;

    window.dispatchEvent(new Event("online"));
    await flush();

    expect(state.failed).toHaveBeenCalledTimes(2);
    expect(state.failed.mock.calls[1][3]).toBe(acknowledgementKey);
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(state.delivered).not.toHaveBeenCalled();
  });

  it("retains accepted delivery and retries only acknowledgement with one stable key", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]).mockResolvedValue([]);
    state.delivered
      .mockRejectedValueOnce(new Error("ack response lost"))
      .mockResolvedValue(occurrence({ status: "delivered" }));
    const { onToast, onSound } = renderWorker({ system: false, toast: true, sound: true });
    await flush();
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onSound).toHaveBeenCalledTimes(1);
    const acknowledgementKey = state.delivered.mock.calls[0][3] as string;

    window.dispatchEvent(new Event("online"));
    await flush();

    expect(state.delivered).toHaveBeenCalledTimes(2);
    expect(state.delivered.mock.calls[1][3]).toBe(acknowledgementKey);
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onSound).toHaveBeenCalledTimes(1);
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("retains accepted delivery across a worker gate restart in the same mounted process", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]).mockResolvedValue([]);
    state.delivered
      .mockRejectedValueOnce(new Error("ack unavailable"))
      .mockResolvedValue(occurrence({ status: "delivered" }));
    const onToast = vi.fn();
    const onSound = vi.fn();
    const { rerender } = renderHook(
      ({ enabled }) =>
        useReminders({
          refreshSettings: async () => ({ system: false, toast: true, sound: false }),
          onToast,
          onSound,
          enabled,
        }),
      { initialProps: { enabled: true } },
    );
    await flush();
    const acknowledgementKey = state.delivered.mock.calls[0][3] as string;

    rerender({ enabled: false });
    rerender({ enabled: true });
    await flush();

    expect(onToast).toHaveBeenCalledTimes(1);
    expect(state.delivered).toHaveBeenCalledTimes(2);
    expect(state.delivered.mock.calls[1][3]).toBe(acknowledgementKey);
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("uses a same-owner active claim to finish a retained acknowledgement without repeating channels", async () => {
    state.claim.mockResolvedValueOnce([occurrence()]).mockResolvedValueOnce([occurrence()]);
    state.delivered
      .mockRejectedValueOnce(new Error("ack unavailable"))
      .mockRejectedValueOnce(new Error("claim must be re-established"))
      .mockResolvedValue(occurrence({ status: "delivered" }));
    const { onToast } = renderWorker({ system: false, toast: true, sound: false });
    await flush();

    window.dispatchEvent(new Event("online"));
    await flush();

    expect(state.claim).toHaveBeenCalledTimes(2);
    expect(state.delivered).toHaveBeenCalledTimes(3);
    expect(new Set(state.delivered.mock.calls.map((call) => call[3])).size).toBe(1);
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(state.failed).not.toHaveBeenCalled();
  });

  it("pauses, drains an in-flight native delivery through acknowledgement, then releases", async () => {
    state.tauri = true;
    const native = deferred<void>();
    state.claim.mockResolvedValueOnce([occurrence()]);
    state.nativeDeliver.mockReturnValueOnce(native.promise);
    renderWorker({ system: true, toast: false, sound: false });
    await flush();
    expect(state.nativeDeliver).toHaveBeenCalledTimes(1);

    const preparation = dispatchLifecycleJoin(RENDERER_SHUTDOWN_PREPARATION_EVENT);
    await flush();
    expect(state.release).not.toHaveBeenCalled();

    native.resolve();
    await preparation;
    expect(state.delivered).toHaveBeenCalledTimes(1);
    expect(state.release).toHaveBeenCalledTimes(1);
    expect(state.delivered.mock.invocationCallOrder[0]).toBeLessThan(
      state.release.mock.invocationCallOrder[0],
    );
  });

  it("reacquires immediately after a canceled prepared restart", async () => {
    renderWorker();
    await flush();
    await dispatchLifecycleJoin(RENDERER_SHUTDOWN_PREPARATION_EVENT);
    expect(state.release).toHaveBeenCalledTimes(1);

    await dispatchLifecycleJoin(RENDERER_SHUTDOWN_CANCELLATION_EVENT);
    expect(state.acquire).toHaveBeenCalledTimes(2);
    expect(state.claim).toHaveBeenCalledTimes(2);
  });

  it("resumes the same owner after a release failure without waiting for lease expiry", async () => {
    state.release.mockRejectedValueOnce(new Error("storage unavailable"));
    renderWorker();
    await flush();

    await expect(dispatchLifecycleJoin(RENDERER_SHUTDOWN_PREPARATION_EVENT)).rejects.toThrow(
      "storage unavailable",
    );
    const releaseKey = state.release.mock.calls[0][1] as string;
    expect(parseOperationIdentity(releaseKey)).not.toBeNull();
    const claimsBeforeCancellation = state.claim.mock.calls.length;
    await dispatchLifecycleJoin(RENDERER_SHUTDOWN_CANCELLATION_EVENT);

    expect(state.release.mock.calls[1][1]).toBe(releaseKey);
    expect(state.claim.mock.calls.length).toBeGreaterThan(claimsBeforeCancellation);
  });

  it("resolves a lost release before reacquiring and uses a fresh release on second shutdown", async () => {
    const clock = () => new Date(Date.now());
    const { service } = realReminderBackend(clock);
    const releaseResults = new Map<string, { released: boolean }>();
    let loseFirstResponse = true;
    state.acquire.mockImplementation(async (ownerId: string) => service.acquireOwner(ownerId));
    state.renew.mockImplementation(async (ownerId: string) => service.renewOwner(ownerId));
    state.release.mockImplementation(async (ownerId: string, identity: string) => {
      const replay = releaseResults.get(identity);
      if (replay) return replay;
      const outcome = service.releaseOwner(ownerId);
      releaseResults.set(identity, outcome);
      if (loseFirstResponse) {
        loseFirstResponse = false;
        throw new Error("release response lost");
      }
      return outcome;
    });

    renderWorker();
    await flush();
    await expect(dispatchLifecycleJoin(RENDERER_SHUTDOWN_PREPARATION_EVENT)).rejects.toThrow(
      "release response lost",
    );
    const firstReleaseKey = state.release.mock.calls[0][1] as string;

    await dispatchLifecycleJoin(RENDERER_SHUTDOWN_CANCELLATION_EVENT);
    expect(state.release.mock.calls[1][1]).toBe(firstReleaseKey);
    expect(state.acquire).toHaveBeenCalledTimes(2);

    await dispatchLifecycleJoin(RENDERER_SHUTDOWN_PREPARATION_EVENT);
    const secondReleaseKey = state.release.mock.calls[2][1] as string;
    expect(secondReleaseKey).not.toBe(firstReleaseKey);
    expect(releaseResults.get(secondReleaseKey)).toEqual({ released: true });
    expect(service.acquireOwner("post-shutdown-owner").acquired).toBe(true);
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
