/**
 * Reminder lease/claim/settle + channel-gated presentation with fake timers.
 * Control-plane paths never send Idempotency-Key (covered by client tests too).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const acquireReminderLease = vi.fn();
const renewReminderLease = vi.fn();
const releaseReminderLease = vi.fn();
const claimDueReminders = vi.fn();
const settleReminderDelivered = vi.fn();
const settleReminderFailed = vi.fn();
const markOwnerLostReminders = vi.fn();
const getTask = vi.fn();
const subscribeReminderWakes = vi.fn();

vi.mock("../api/client", () => ({
  acquireReminderLease: (...args: unknown[]) => acquireReminderLease(...args),
  renewReminderLease: (...args: unknown[]) => renewReminderLease(...args),
  releaseReminderLease: (...args: unknown[]) => releaseReminderLease(...args),
  claimDueReminders: (...args: unknown[]) => claimDueReminders(...args),
  settleReminderDelivered: (...args: unknown[]) => settleReminderDelivered(...args),
  settleReminderFailed: (...args: unknown[]) => settleReminderFailed(...args),
  markOwnerLostReminders: (...args: unknown[]) => markOwnerLostReminders(...args),
  getTask: (...args: unknown[]) => getTask(...args),
  subscribeReminderWakes: (...args: unknown[]) => subscribeReminderWakes(...args),
}));

import { presentReminderChannels, useReminderDelivery } from "./useReminderDelivery";

let root: Root | undefined;

function renderHook(hook: () => void) {
  function Harness() {
    hook();
    return null;
  }

  const mounted = createRoot(document.createElement("div"));
  root = mounted;
  act(() => mounted.render(createElement(Harness)));
}

describe("presentReminderChannels", () => {
  it("only attempts web notification when allowed", async () => {
    const tryWeb = vi.fn().mockResolvedValue(true);
    const onInApp = vi.fn();
    const result = await presentReminderChannels({
      title: "Ship",
      allowedChannels: ["in_app"],
      soundEnabled: false,
      onInApp,
      tryWebNotification: tryWeb,
    });
    expect(tryWeb).not.toHaveBeenCalled();
    expect(onInApp).toHaveBeenCalled();
    expect(result).toEqual({ channel: "in_app" });
  });

  it("acks web_notification when that channel presents", async () => {
    const result = await presentReminderChannels({
      title: "Ship",
      allowedChannels: ["web_notification", "in_app"],
      soundEnabled: false,
      onInApp: vi.fn(),
      tryWebNotification: async () => true,
    });
    expect(result).toEqual({ channel: "web_notification" });
  });

  it("allows sound as the sole successful delivery channel", async () => {
    const result = await presentReminderChannels({
      title: "Ship",
      allowedChannels: ["sound"],
      soundEnabled: true,
      onInApp: vi.fn(),
      playSound: async () => true,
      tryWebNotification: async () => true,
    });
    expect(result).toEqual({ channel: "sound" });
  });

  it("never acks a channel that was not presented and fails when none succeed", async () => {
    const onInApp = vi.fn();
    const result = await presentReminderChannels({
      title: "Ship",
      allowedChannels: ["web_notification", "sound"],
      soundEnabled: true,
      onInApp,
      playSound: async () => false,
      tryWebNotification: async () => false,
    });
    expect(onInApp).not.toHaveBeenCalled();
    expect(result).toEqual({ failed: true });
  });

  it("does not treat locked audio as presentation", async () => {
    const result = await presentReminderChannels({
      title: "Ship",
      allowedChannels: ["sound"],
      soundEnabled: true,
      onInApp: vi.fn(),
      playSound: async () => false,
    });
    expect(result).toEqual({ failed: true });
  });

  it("does not acknowledge a hidden desktop toast or a native-only preference", async () => {
    const onInApp = vi.fn(() => false);
    const result = await presentReminderChannels({
      title: "Submit timesheet",
      allowedChannels: ["native", "in_app"],
      soundEnabled: false,
      onInApp,
    });
    expect(onInApp).toHaveBeenCalledOnce();
    expect(result).toEqual({ failed: true });
    onInApp.mockClear();
    await expect(
      presentReminderChannels({
        title: "Submit timesheet",
        allowedChannels: ["native"],
        soundEnabled: false,
        onInApp,
      }),
    ).resolves.toEqual({ failed: true });
    expect(onInApp).not.toHaveBeenCalled();
  });
});

const due = {
  task_id: "task-1",
  remind_at: "2026-07-23T10:29:00Z",
  claim_term: "claim-1",
  claim_attempt: 1,
  claim_expires_at: "2026-07-23T10:31:30Z",
};

function foreground(focused: boolean, visible = true) {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(focused);
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue(visible ? "visible" : "hidden");
  return {
    focus(next: boolean) {
      focus.mockReturnValue(next);
      window.dispatchEvent(new Event(next ? "focus" : "blur"));
    },
    visible(next: boolean) {
      visibility.mockReturnValue(next ? "visible" : "hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("useReminderDelivery", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
    claimDueReminders.mockResolvedValue({ reminders: [due] });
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
    releaseReminderLease.mockResolvedValue(undefined);
    subscribeReminderWakes.mockImplementation(() => () => undefined);

    // No Notification API → toast fallback path.
    vi.stubGlobal("Notification", undefined);
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("acquires and renews only when a desktop view is visible and focused", async () => {
    const app = foreground(false, false);
    const onInApp = vi.fn();
    let wake!: () => void;
    subscribeReminderWakes.mockImplementation((notify: () => void) => {
      wake = notify;
      return () => undefined;
    });
    acquireReminderLease.mockResolvedValueOnce({ fence_term: "fence-1" });
    acquireReminderLease.mockResolvedValue({ fence_term: "fence-2" });
    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        foregroundOnly: true,
        onInApp,
        allowedChannels: ["in_app"],
      }),
    );
    await act(async () => app.focus(true));
    expect(acquireReminderLease).not.toHaveBeenCalled();
    await act(async () => app.visible(true));
    expect(onInApp).toHaveBeenCalledOnce();
    await act(async () => app.focus(false));
    expect(releaseReminderLease).toHaveBeenCalledExactlyOnceWith({ fence_term: "fence-1" });
    await act(async () => {
      wake();
      vi.advanceTimersByTime(60_000);
    });
    expect(claimDueReminders).toHaveBeenCalledTimes(1);
    expect(acquireReminderLease).toHaveBeenCalledTimes(1);
    expect(renewReminderLease).not.toHaveBeenCalled();
    await act(async () => app.focus(true));
    expect(claimDueReminders).toHaveBeenLastCalledWith({ fence_term: "fence-2", limit: 20 });
    expect(onInApp).toHaveBeenCalledTimes(2);
  });

  it("hands back an acquisition completed across a desktop blur/refocus", async () => {
    const app = foreground(true);
    const initial = deferred<{ fence_term: string }>();
    acquireReminderLease.mockReturnValueOnce(initial.promise);
    acquireReminderLease.mockResolvedValue({ fence_term: "fence-2" });
    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        foregroundOnly: true,
        onInApp: vi.fn(),
        allowedChannels: ["in_app"],
      }),
    );
    await act(async () => app.focus(false));
    await act(async () => app.focus(true));
    await act(async () => initial.resolve({ fence_term: "fence-1" }));
    expect(releaseReminderLease).toHaveBeenCalledExactlyOnceWith({ fence_term: "fence-1" });
    expect(markOwnerLostReminders).toHaveBeenCalledExactlyOnceWith({ fence_term: "fence-2" });
    expect(claimDueReminders).toHaveBeenCalledExactlyOnceWith({ fence_term: "fence-2", limit: 20 });
  });

  it.each(["claim", "title"] as const)(
    "hands back a desktop claim when hiding during the %s request",
    async (stage) => {
      const app = foreground(true);
      const onInApp = vi.fn();
      const claim = deferred<{ reminders: (typeof due)[] }>();
      const title = deferred<{ title: string }>();
      if (stage === "claim") claimDueReminders.mockReturnValueOnce(claim.promise);
      else getTask.mockReturnValueOnce(title.promise);
      renderHook(() =>
        useReminderDelivery({
          enabled: true,
          foregroundOnly: true,
          onInApp,
          allowedChannels: ["in_app"],
        }),
      );
      await act(async () => {});
      expect(stage === "claim" ? claimDueReminders : getTask).toHaveBeenCalledOnce();
      await act(async () => app.visible(false));
      expect(releaseReminderLease).toHaveBeenCalledExactlyOnceWith({ fence_term: "fence-1" });
      await act(async () => {
        claim.resolve({ reminders: [due] });
        title.resolve({ title: "Ship docs" });
      });
      expect(onInApp).not.toHaveBeenCalled();
      expect(settleReminderDelivered).not.toHaveBeenCalled();
      expect(settleReminderFailed).not.toHaveBeenCalled();
    },
  );

  it("releases a sound-only reminder without settlement if desktop audio is waiting on blur", async () => {
    const app = foreground(true);
    const playSound = vi.fn(
      (signal?: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          signal?.addEventListener("abort", () => resolve(false), { once: true });
        }),
    );
    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        foregroundOnly: true,
        onInApp: vi.fn(),
        playSound,
        soundEnabled: true,
        allowedChannels: ["sound"],
      }),
    );
    await act(async () => {});
    expect(playSound).toHaveBeenCalledOnce();
    await act(async () => app.focus(false));
    expect(releaseReminderLease).toHaveBeenCalledExactlyOnceWith({ fence_term: "fence-1" });
    expect(settleReminderDelivered).not.toHaveBeenCalled();
    expect(settleReminderFailed).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "after blur, only acknowledges an already-started successful toast (%s)",
    async (accepted) => {
      const app = foreground(true);
      const result = deferred<boolean>();
      const onInApp = vi.fn().mockReturnValue(result.promise);
      const playSound = vi.fn().mockReturnValue(true);
      renderHook(() =>
        useReminderDelivery({
          enabled: true,
          foregroundOnly: true,
          onInApp,
          playSound,
          soundEnabled: true,
          allowedChannels: ["in_app", "sound"],
        }),
      );
      await act(async () => {});
      expect(onInApp).toHaveBeenCalledOnce();
      await act(async () => app.focus(false));
      expect(releaseReminderLease).not.toHaveBeenCalled();
      await act(async () => result.resolve(accepted));
      expect(playSound).not.toHaveBeenCalled();
      expect(settleReminderFailed).not.toHaveBeenCalled();
      expect(releaseReminderLease).toHaveBeenCalledExactlyOnceWith({ fence_term: "fence-1" });
      if (accepted) {
        expect(settleReminderDelivered).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ task_id: "task-1", channel: "in_app" }),
        );
        expect(settleReminderDelivered.mock.invocationCallOrder[0]).toBeLessThan(
          releaseReminderLease.mock.invocationCallOrder[0]!,
        );
      } else {
        expect(settleReminderDelivered).not.toHaveBeenCalled();
      }
    },
  );

  it("acquires, claims, presents via toast fallback, and settles delivered", async () => {
    const onInApp = vi.fn().mockResolvedValue(undefined);

    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        onInApp,
        allowedChannels: ["in_app"],
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(acquireReminderLease).toHaveBeenCalledWith({ lease_secs: 90 });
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

  it("recovers expired claims before a replacement owner claims for redelivery", async () => {
    const onInApp = vi.fn().mockResolvedValue(undefined);
    markOwnerLostReminders.mockResolvedValue({ marked: 1 });

    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        onInApp,
        allowedChannels: ["in_app"],
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(markOwnerLostReminders).toHaveBeenCalledWith({ fence_term: "fence-1" });
    expect(markOwnerLostReminders.mock.invocationCallOrder[0]).toBeLessThan(
      claimDueReminders.mock.invocationCallOrder[0]!,
    );
    expect(onInApp).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1", title: "Ship docs" }),
    );
  });

  it("claims on the replacement lease after one stale-lease wake", async () => {
    let wake: (() => void) | undefined;
    subscribeReminderWakes.mockImplementation((notify: () => void) => {
      wake = notify;
      return () => undefined;
    });
    acquireReminderLease.mockResolvedValueOnce({ fence_term: "fence-1" });
    acquireReminderLease.mockResolvedValue({ fence_term: "fence-2" });
    claimDueReminders
      .mockResolvedValueOnce({ reminders: [] })
      .mockRejectedValueOnce(new Error("reminder lease is no longer current"));

    const onInApp = vi.fn();
    renderHook(() =>
      useReminderDelivery({ enabled: true, onInApp, allowedChannels: ["in_app", "native"] }),
    );
    await act(async () => {});
    await act(async () => wake?.());

    expect(onInApp).toHaveBeenCalledOnce();
    expect(settleReminderDelivered).toHaveBeenCalledWith(
      expect.objectContaining({
        fence_term: "fence-2",
        task_id: "task-1",
        channel: "in_app",
      }),
    );
  });

  it("settles failed when presentation throws", async () => {
    const onInApp = vi.fn().mockRejectedValue(new Error("toast failed"));

    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        onInApp,
        allowedChannels: ["in_app"],
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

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

  it("settles failed when no permitted channel can present", async () => {
    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        onInApp: vi.fn(),
        allowedChannels: ["web_notification"],
        soundEnabled: false,
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(settleReminderFailed).toHaveBeenCalledWith(
      expect.objectContaining({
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

    renderHook(() =>
      useReminderDelivery({
        enabled: true,
        onInApp: vi.fn(),
        allowedChannels: ["in_app"],
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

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
});
