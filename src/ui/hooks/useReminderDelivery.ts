/**
 * Browser reminder owner/delivery client.
 *
 * After authenticated app load: one random client id, fenced lease
 * acquire/renew/release, wake-only SSE, claim due work, present via
 * confirmed notification channels only, settle delivered only after a
 * permitted presentation succeeds.
 *
 * Control-plane calls never send idempotency keys. Delivery is at-least-once
 * across crash-before-ack. No polling loop. Permission is never requested
 * automatically.
 */
import { useEffect, useRef } from "react";
import {
  acquireReminderLease,
  claimDueReminders,
  getTask,
  markOwnerLostReminders,
  releaseReminderLease,
  renewReminderLease,
  settleReminderDelivered,
  settleReminderFailed,
  subscribeReminderWakes,
  type ClaimedReminderDto,
  type ReminderChannelDto,
  type ReminderFailureCodeDto,
} from "../api/client";

export const REMINDER_LEASE_SECS = 90;
export const REMINDER_RENEW_INTERVAL_MS = 30_000;
export const REMINDER_CLAIM_LIMIT = 20;

export type ReminderPresentation = {
  taskId: string;
  title: string;
  remindAt: string;
};

export type UseReminderDeliveryOptions = {
  enabled: boolean;
  /** Desktop gives up the browser lease whenever its webview cannot present. */
  foregroundOnly?: boolean;
  onInApp: (reminder: ReminderPresentation) => boolean | void | Promise<boolean | void>;
  /**
   * Optional sound presentation. Must return whether audio actually played
   * (AudioContext unavailable/locked → false).
   */
  playSound?: (signal?: AbortSignal) => boolean | Promise<boolean>;
  soundEnabled?: boolean;
  /** Confirmed `notifications.channels`. Omitted channels are never presented or acked. */
  allowedChannels?: readonly ReminderChannelDto[];
};

function createClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `reminder-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function presentBrowserNotification(title: string): Promise<boolean> {
  if (typeof Notification === "undefined") return false;
  if (Notification.permission !== "granted") return false;
  try {
    // Construction is the presentation signal for web notifications.
    new Notification("Junban Reminder", { body: title });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ask for notification permission if the browser has not decided yet, and report where it stands
 * (`null` when this browser has no notifications). Browsers only show the prompt during a user
 * gesture, so call this directly from a click — never on load.
 */
export async function requestNotificationPermission(): Promise<NotificationPermission | null> {
  if (typeof Notification === "undefined") return null;
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    // Toast delivery remains available when allowed.
    return Notification.permission;
  }
}

/** Pure channel selection for tests and delivery. */
export async function presentReminderChannels(args: {
  title: string;
  allowedChannels: readonly ReminderChannelDto[];
  soundEnabled: boolean;
  onInApp: () => boolean | void | Promise<boolean | void>;
  playSound?: () => boolean | Promise<boolean>;
  tryWebNotification?: (title: string) => boolean | Promise<boolean>;
  canPresent?: () => boolean;
}): Promise<{ channel: ReminderChannelDto } | { failed: true }> {
  const allowed = new Set(args.allowedChannels);
  const tryWeb = args.tryWebNotification ?? presentBrowserNotification;
  const canPresent = args.canPresent ?? (() => true);

  let presented: ReminderChannelDto | null = null;

  if (allowed.has("web_notification") && canPresent()) {
    if (await tryWeb(args.title)) {
      presented = "web_notification";
    }
  }

  if (!presented && allowed.has("in_app") && canPresent() && (await args.onInApp()) !== false) {
    presented = "in_app";
  }

  let soundPresented = false;
  if (args.soundEnabled && allowed.has("sound") && args.playSound && canPresent()) {
    try {
      soundPresented = Boolean(await args.playSound());
    } catch {
      soundPresented = false;
    }
  }

  if (presented) {
    return { channel: presented };
  }
  if (soundPresented) {
    return { channel: "sound" };
  }
  return { failed: true };
}

export function useReminderDelivery({
  enabled,
  foregroundOnly = false,
  onInApp,
  playSound,
  soundEnabled = false,
  allowedChannels,
}: UseReminderDeliveryOptions): void {
  const onInAppRef = useRef(onInApp);
  const playSoundRef = useRef(playSound);
  const soundEnabledRef = useRef(soundEnabled);
  const allowedChannelsRef = useRef(allowedChannels);
  onInAppRef.current = onInApp;
  playSoundRef.current = playSound;
  soundEnabledRef.current = soundEnabled;
  allowedChannelsRef.current = allowedChannels;

  const clientIdRef = useRef<string | null>(null);
  clientIdRef.current ??= createClientId();

  useEffect(() => {
    if (!enabled) return;

    let mounted = true;
    let fenceTerm: string | null = null;
    let renewTimer: ReturnType<typeof setInterval> | null = null;
    let claimInFlight = false;
    const isForeground = () => document.visibilityState === "visible" && document.hasFocus();
    let foreground = !foregroundOnly || isForeground();
    let pageActive = true;
    let activityRevision = 0;
    let acquiring = false;
    let releasing = false;
    let presenting = false;
    let soundPlayback: AbortController | null = null;
    let retiring = false;

    const canWork = () =>
      mounted && (!foregroundOnly || (pageActive && foreground && isForeground() && !retiring));
    const ownsActiveTerm = (term: string) => canWork() && fenceTerm === term;

    const clearRenew = () => {
      if (renewTimer !== null) {
        clearInterval(renewTimer);
        renewTimer = null;
      }
    };

    const releaseTerm = async (term: string) => {
      try {
        await releaseReminderLease({ fence_term: term });
      } catch {
        // Expiry remains authoritative when the owner could not be reached.
      }
    };

    async function release() {
      const term = fenceTerm;
      fenceTerm = null;
      clearRenew();
      if (!term) return;
      releasing = true;
      try {
        await releaseTerm(term);
      } finally {
        releasing = false;
        if (foregroundOnly && canWork()) void acquire();
      }
    }

    function standDown() {
      activityRevision++;
      clearRenew();
      // Only finish acknowledging a presentation already started while focused.
      // A claim or title read alone does not prevent handing the work back.
      if (presenting) {
        retiring = true;
        soundPlayback?.abort();
      } else {
        void release();
      }
    }

    const settleDelivered = async (
      reminder: ClaimedReminderDto,
      channel: ReminderChannelDto,
      term: string,
    ) => {
      await settleReminderDelivered({
        fence_term: term,
        task_id: reminder.task_id,
        remind_at: reminder.remind_at,
        claim_attempt: reminder.claim_attempt,
        channel,
      });
    };

    const settleFailed = async (
      reminder: ClaimedReminderDto,
      error: ReminderFailureCodeDto,
      term: string,
    ) => {
      await settleReminderFailed({
        fence_term: term,
        task_id: reminder.task_id,
        remind_at: reminder.remind_at,
        claim_attempt: reminder.claim_attempt,
        error,
      });
    };

    const deliverOne = async (reminder: ClaimedReminderDto, term: string) => {
      let title = "Reminder";
      try {
        const task = await getTask(reminder.task_id);
        title = task.title;
      } catch {
        // Presentation can still proceed with a generic title.
      }
      if (!ownsActiveTerm(term)) return;

      presenting = true;
      try {
        const play = playSoundRef.current;
        let result: Awaited<ReturnType<typeof presentReminderChannels>> = { failed: true };
        try {
          result = await presentReminderChannels({
            title,
            allowedChannels: allowedChannelsRef.current ?? [],
            soundEnabled: soundEnabledRef.current,
            canPresent: () => ownsActiveTerm(term),
            onInApp: () =>
              onInAppRef.current({
                taskId: reminder.task_id,
                title,
                remindAt: reminder.remind_at,
              }),
            playSound: play
              ? () => {
                  if (foregroundOnly) soundPlayback = new AbortController();
                  return play(soundPlayback?.signal);
                }
              : undefined,
          });
        } catch {
          // A throwing channel did not present.
        }
        if (!mounted || fenceTerm !== term) return;
        if ("channel" in result) await settleDelivered(reminder, result.channel, term);
        else if (ownsActiveTerm(term)) await settleFailed(reminder, "channel_failed", term);
      } catch {
        // A failed acknowledgment must not overwrite an accepted presentation.
      } finally {
        presenting = false;
        soundPlayback = null;
        if (retiring) {
          retiring = false;
          void release();
        }
      }
    };

    const claimAndDeliver = async () => {
      if (!canWork() || !fenceTerm || acquiring || claimInFlight) return;
      claimInFlight = true;
      const term = fenceTerm;
      let lost = false;
      try {
        const { reminders } = await claimDueReminders({
          fence_term: term,
          limit: REMINDER_CLAIM_LIMIT,
        });
        if (!ownsActiveTerm(term)) return;
        for (const reminder of reminders) {
          if (!ownsActiveTerm(term)) return;
          await deliverOne(reminder, term);
        }
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : "";
        if (/owner|fence|lease|stale/i.test(message) && fenceTerm === term) {
          lost = true;
          fenceTerm = null;
          clearRenew();
        }
      } finally {
        claimInFlight = false;
        // A replacement must claim only after the old single-flight guard is clear.
        if (canWork() && fenceTerm && fenceTerm !== term) void claimAndDeliver();
        else if (canWork() && lost) void acquire();
      }
    };

    const startRenew = () => {
      clearRenew();
      renewTimer = setInterval(() => {
        void (async () => {
          if (!canWork() || !fenceTerm) return;
          const term = fenceTerm;
          try {
            const lease = await renewReminderLease({
              fence_term: term,
              lease_secs: REMINDER_LEASE_SECS,
            });
            if (!ownsActiveTerm(term)) return;
            fenceTerm = lease.fence_term;
          } catch {
            if (ownsActiveTerm(term)) {
              fenceTerm = null;
              clearRenew();
              await acquire();
            }
          }
        })();
      }, REMINDER_RENEW_INTERVAL_MS);
    };

    async function acquire() {
      if (!canWork() || fenceTerm || acquiring || releasing) return;
      acquiring = true;
      const revision = activityRevision;
      try {
        const { fence_term: term } = await acquireReminderLease({
          lease_secs: REMINDER_LEASE_SECS,
        });
        if (!canWork() || revision !== activityRevision) {
          await releaseTerm(term);
          return;
        }

        // A new fence may have inherited claims from a browser that crashed
        // before settling them. Recover those rows before any new claim.
        fenceTerm = term;
        await markOwnerLostReminders({ fence_term: term });
        if (!ownsActiveTerm(term)) {
          if (fenceTerm === term) await release();
          return;
        }
        startRenew();
      } catch {
        await release();
        // A later wake will retry acquisition.
      } finally {
        acquiring = false;
        if (revision !== activityRevision && canWork()) void acquire();
      }
      void claimAndDeliver();
    }

    const syncForeground = () => {
      foreground = isForeground();
      if (canWork()) void acquire();
      else if (!foreground) standDown();
    };
    const onBlur = () => {
      foreground = false;
      standDown();
    };
    const onPageHide = () => {
      pageActive = false;
      if (foregroundOnly) standDown();
      else void release();
    };
    const onPageShow = () => {
      pageActive = true;
      syncForeground();
    };
    if (foregroundOnly) {
      window.addEventListener("focus", syncForeground);
      window.addEventListener("blur", onBlur);
      window.addEventListener("pageshow", onPageShow);
      document.addEventListener("visibilitychange", syncForeground);
    }
    window.addEventListener("pagehide", onPageHide);
    const stopWakes = subscribeReminderWakes(() => {
      if (!canWork()) return;
      if (fenceTerm) void claimAndDeliver();
      else void acquire();
    });
    void acquire();

    return () => {
      mounted = false;
      if (foregroundOnly) {
        window.removeEventListener("focus", syncForeground);
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("pageshow", onPageShow);
        document.removeEventListener("visibilitychange", syncForeground);
      }
      window.removeEventListener("pagehide", onPageHide);
      stopWakes();
      soundPlayback?.abort();
      void release();
    };
  }, [enabled, foregroundOnly]);
}
