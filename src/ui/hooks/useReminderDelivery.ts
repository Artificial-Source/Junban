/**
 * Browser reminder owner/delivery client.
 *
 * After authenticated app load: one random client id, fenced lease
 * acquire/renew/release, wake-only SSE, claim due work, present via
 * Notification (when granted) or in-app toast, optional WebAudio after user
 * activation, settle delivered only after presentation succeeds.
 *
 * Control-plane calls never send idempotency keys. Delivery is at-least-once
 * across crash-before-ack. No polling loop.
 */
import { useEffect, useRef } from "react";
import {
  ApiError,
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

/** Stale fence / lost ownership: structured conflict only, never message text. */
function isFenceConflict(caught: unknown): boolean {
  return caught instanceof ApiError && (caught.status === 409 || caught.code === "conflict");
}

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
  onInApp: (reminder: ReminderPresentation) => void | Promise<void>;
  /** Optional short sound after user activation; never required for delivery. */
  playSound?: () => void | Promise<void>;
  soundEnabled?: boolean;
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
 * Request notification permission without blocking the caller.
 * Returns the resulting permission string.
 */
export function requestNotificationPermissionNonBlocking(): void {
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "default") return;
  try {
    void Notification.requestPermission();
  } catch {
    // Ignore; toast delivery remains available.
  }
}

export function useReminderDelivery({
  enabled,
  onInApp,
  playSound,
  soundEnabled = false,
}: UseReminderDeliveryOptions): void {
  const onInAppRef = useRef(onInApp);
  const playSoundRef = useRef(playSound);
  const soundEnabledRef = useRef(soundEnabled);
  onInAppRef.current = onInApp;
  playSoundRef.current = playSound;
  soundEnabledRef.current = soundEnabled;

  const clientIdRef = useRef<string | null>(null);
  clientIdRef.current ??= createClientId();

  useEffect(() => {
    if (!enabled) return;

    let mounted = true;
    let fenceTerm: string | null = null;
    let renewTimer: ReturnType<typeof setInterval> | null = null;
    let claimInFlight = false;
    let stopWakes: (() => void) | null = null;

    const clearRenew = () => {
      if (renewTimer !== null) {
        clearInterval(renewTimer);
        renewTimer = null;
      }
    };

    const release = async () => {
      const term = fenceTerm;
      fenceTerm = null;
      clearRenew();
      if (!term) return;
      try {
        await releaseReminderLease({ fence_term: term });
      } catch {
        // Best-effort release on teardown.
      }
    };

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

      let channel: ReminderChannelDto | null = null;
      try {
        const notified = await presentBrowserNotification(title);
        if (notified) {
          channel = "web_notification";
        } else {
          await onInAppRef.current({
            taskId: reminder.task_id,
            title,
            remindAt: reminder.remind_at,
          });
          channel = "in_app";
        }

        if (soundEnabledRef.current && playSoundRef.current) {
          try {
            await playSoundRef.current();
          } catch {
            // Sound is optional and never required for delivery ack.
          }
        }

        await settleDelivered(reminder, channel, term);
      } catch {
        try {
          await settleFailed(reminder, "channel_failed", term);
        } catch {
          // Claim expiry remains authoritative.
        }
      }
    };

    // Assigned below so claim/renew paths can request a fresh fence without nesting.
    let acquire: () => Promise<void> = async () => undefined;

    const claimAndDeliver = async () => {
      if (!mounted || !fenceTerm || claimInFlight) return;
      claimInFlight = true;
      const term = fenceTerm;
      let reacquire = false;
      try {
        // Replacement (or same) owner recovers expired prior claims under the
        // live fence before claiming. Rows return to pending with backoff; the
        // server wake loop surfaces them after next_attempt_at.
        try {
          await markOwnerLostReminders({ fence_term: term });
        } catch (caught) {
          if (isFenceConflict(caught) && fenceTerm === term) {
            fenceTerm = null;
            clearRenew();
            reacquire = true;
          }
          // Non-conflict sweep failure: still try ordinary pending claims.
        }

        if (!reacquire && mounted && fenceTerm === term) {
          const { reminders } = await claimDueReminders({
            fence_term: term,
            limit: REMINDER_CLAIM_LIMIT,
          });
          if (!mounted || fenceTerm !== term) return;
          for (const reminder of reminders) {
            if (!mounted || fenceTerm !== term) return;
            await deliverOne(reminder, term);
          }
        }
      } catch (caught) {
        if (isFenceConflict(caught) && fenceTerm === term) {
          fenceTerm = null;
          clearRenew();
          reacquire = true;
        }
      } finally {
        claimInFlight = false;
      }
      // Do not return from the try above before this: a try-return skips this path.
      if (reacquire && mounted && !fenceTerm) {
        await acquire();
      }
    };

    const startRenew = () => {
      clearRenew();
      renewTimer = setInterval(() => {
        void (async () => {
          if (!mounted || !fenceTerm) return;
          const term = fenceTerm;
          try {
            const lease = await renewReminderLease({
              fence_term: term,
              lease_secs: REMINDER_LEASE_SECS,
            });
            if (!mounted) return;
            fenceTerm = lease.fence_term;
          } catch {
            if (fenceTerm === term) {
              fenceTerm = null;
              clearRenew();
              await acquire();
            }
          }
        })();
      }, REMINDER_RENEW_INTERVAL_MS);
    };

    acquire = async () => {
      if (!mounted || fenceTerm) return;
      try {
        const lease = await acquireReminderLease({ lease_secs: REMINDER_LEASE_SECS });
        if (!mounted) {
          try {
            await releaseReminderLease({ fence_term: lease.fence_term });
          } catch {
            // ignore
          }
          return;
        }
        fenceTerm = lease.fence_term;
        startRenew();
        await claimAndDeliver();
      } catch {
        // A later wake will retry acquisition.
      }
    };

    void acquire();
    stopWakes = subscribeReminderWakes(() => {
      if (!mounted) return;
      if (!fenceTerm) {
        void acquire();
        return;
      }
      void claimAndDeliver();
    });

    const onPageHide = () => {
      void release();
    };
    window.addEventListener("pagehide", onPageHide);

    return () => {
      mounted = false;
      window.removeEventListener("pagehide", onPageHide);
      stopWakes?.();
      void release();
    };
  }, [enabled]);
}
