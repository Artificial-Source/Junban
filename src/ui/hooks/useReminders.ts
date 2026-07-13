import { useEffect, useRef } from "react";
import type { Task } from "../../core/types.js";
import {
  REMINDER_OWNER_ID_MAX_LENGTH,
  type ReminderOccurrenceRow,
} from "../../storage/interface.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { generateId } from "../../utils/ids.js";
import { isTauri } from "../../utils/tauri.js";
import {
  acquireReminderOwner,
  claimDueReminders,
  markReminderDelivered,
  markReminderFailed,
  releaseReminderOwner,
  renewReminderOwner,
} from "../api/reminders.js";
import { getTask } from "../api/tasks.js";
import {
  deliverNativeReminder,
  getNativeNotificationStatus,
  listenForNativeReminderHeartbeats,
} from "../native-reminders.js";

export const REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS = 30_000;
export const REMINDER_FALLBACK_CHECK_INTERVAL_MS = 30_000;
const REMINDER_CLAIM_BATCH_SIZE = 20;
const NATIVE_OCCURRENCE_ID_MAX_CHARS = 1024;
const NATIVE_TASK_ID_MAX_CHARS = 256;
const NATIVE_TITLE_MAX_CHARS = 500;

export interface ReminderDeliverySettings {
  system: boolean;
  toast: boolean;
  sound: boolean;
}

export interface ReminderTask {
  id: string;
  title: string;
}

interface UseRemindersOptions {
  settings: ReminderDeliverySettings;
  onToast: (task: ReminderTask) => void | Promise<void>;
  onSound: () => void | Promise<void>;
  onFeedback?: (message: string) => void;
  enabled?: boolean;
}

interface LatestOptions {
  settings: ReminderDeliverySettings;
  onToast: UseRemindersOptions["onToast"];
  onSound: UseRemindersOptions["onSound"];
  onFeedback?: UseRemindersOptions["onFeedback"];
}

function isCurrentOccurrence(task: Task, occurrence: ReminderOccurrenceRow): boolean {
  if (task.status !== "pending" || !task.remindAt) return false;
  const timestamp = Date.parse(task.remindAt);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === occurrence.scheduledAt;
}

function isBoundedPrintable(value: string, maximum: number): boolean {
  return (
    value.trim().length > 0 &&
    Array.from(value).length <= maximum &&
    !Array.from(value).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    })
  );
}

function canUseNativePayload(occurrence: ReminderOccurrenceRow, task: Task): boolean {
  return (
    isBoundedPrintable(occurrence.id, NATIVE_OCCURRENCE_ID_MAX_CHARS) &&
    isBoundedPrintable(task.id, NATIVE_TASK_ID_MAX_CHARS) &&
    isBoundedPrintable(task.title, NATIVE_TITLE_MAX_CHARS)
  );
}

export function createReminderOwnerId(): string {
  const ownerId = `ui-reminder:${generateId()}`;
  if (ownerId.length > REMINDER_OWNER_ID_MAX_LENGTH) {
    throw new Error("Generated reminder owner ID exceeds the backend limit");
  }
  return ownerId;
}

/**
 * Runs the durable reminder owner/claim/deliver workflow for one UI client.
 * Native heartbeat ticks are catch-up signals only; scheduling remains in the
 * backend occurrence/lease state so sleep and hidden-window delays are safe.
 */
export function useReminders({
  settings,
  onToast,
  onSound,
  onFeedback,
  enabled = true,
}: UseRemindersOptions): void {
  const latest = useRef<LatestOptions>({ settings, onToast, onSound, onFeedback });
  latest.current = { settings, onToast, onSound, onFeedback };
  const ownerIdRef = useRef<string | null>(null);
  ownerIdRef.current ??= createReminderOwnerId();

  useEffect(() => {
    if (!enabled) return;

    const ownerId = ownerIdRef.current!;
    let mounted = true;
    let ownsLease = false;
    let leaseGeneration = 0;
    let leaseExpiresAt = 0;
    let checking = false;
    let checkQueued = false;
    let renewalInFlight = false;
    let actionSequence = 0;
    let unlistenHeartbeat: (() => void) | null = null;

    const actionKey = (action: string): string =>
      `${ownerId}:${action}:${(actionSequence += 1).toString(36)}`;

    const loseLease = (): void => {
      if (!ownsLease) return;
      ownsLease = false;
      leaseExpiresAt = 0;
      leaseGeneration += 1;
    };

    const isSameOwnerGeneration = (generation: number): boolean =>
      mounted && ownsLease && generation === leaseGeneration;

    const isActiveOwner = (generation: number): boolean =>
      isSameOwnerGeneration(generation) && Date.now() < leaseExpiresAt;

    const bestEffortRelease = (): void => {
      void releaseReminderOwner(ownerId, actionKey("release")).catch(() => undefined);
    };

    const failOccurrence = async (
      occurrence: ReminderOccurrenceRow,
      generation: number,
      reason: string,
    ): Promise<void> => {
      if (!isActiveOwner(generation)) return;
      try {
        await markReminderFailed(occurrence.id, ownerId, reason, actionKey("failed"));
      } catch {
        recordDiagnostic(
          "reminders",
          "Reminder failure state could not be recorded; claim expiry remains authoritative",
          { ownerActive: isActiveOwner(generation) },
          "warn",
        );
      }
    };

    const deliverOccurrence = async (
      occurrence: ReminderOccurrenceRow,
      generation: number,
    ): Promise<void> => {
      let task: Task;
      try {
        task = await getTask(occurrence.taskId);
      } catch {
        await failOccurrence(occurrence, generation, "task validation unavailable");
        return;
      }
      if (!isActiveOwner(generation)) return;
      if (!isCurrentOccurrence(task, occurrence)) {
        await failOccurrence(occurrence, generation, "stale reminder occurrence");
        return;
      }

      const current = latest.current;
      const channels: string[] = [];
      let systemUnavailable: "denied" | "unavailable" | null = null;

      try {
        if (current.settings.system) {
          if (isTauri()) {
            let status;
            try {
              status = await getNativeNotificationStatus();
            } catch {
              status = null;
            }
            if (
              status?.available &&
              status.permission === "granted" &&
              canUseNativePayload(occurrence, task)
            ) {
              await deliverNativeReminder({
                occurrenceId: occurrence.id,
                taskId: task.id,
                title: task.title,
              });
              channels.push("native");
            } else {
              systemUnavailable = status?.permission === "denied" ? "denied" : "unavailable";
            }
          } else if (typeof Notification === "undefined") {
            systemUnavailable = "unavailable";
          } else if (Notification.permission === "granted") {
            new Notification("Junban Reminder", { body: task.title });
            channels.push("web");
          } else {
            systemUnavailable = Notification.permission === "denied" ? "denied" : "unavailable";
          }
        }

        if (!isActiveOwner(generation)) return;
        if (current.settings.toast) {
          await current.onToast({ id: task.id, title: task.title });
          channels.push("toast");
        }
        if (current.settings.sound) {
          await current.onSound();
          channels.push("sound");
        }
      } catch {
        await failOccurrence(occurrence, generation, "notification channel failed");
        if (isActiveOwner(generation)) {
          current.onFeedback?.("Reminder delivery failed. Junban will retry automatically.");
          recordDiagnostic(
            "reminders",
            "A reminder channel failed and was queued for bounded retry",
            { runtime: isTauri() ? "tauri" : "web" },
            "warn",
          );
        }
        return;
      }

      if (!isActiveOwner(generation)) return;
      if (systemUnavailable) {
        recordDiagnostic(
          "reminders",
          "System notification was unavailable; enabled fallback channels were used",
          {
            runtime: isTauri() ? "tauri" : "web",
            permission: systemUnavailable,
            fallbackChannelCount: channels.length,
          },
          "warn",
        );
        if (!current.settings.toast) {
          current.onFeedback?.(
            `System notifications are ${systemUnavailable}. Junban used enabled fallback channels.`,
          );
        }
      }

      const channel = channels.length > 0 ? channels.join("+") : "suppressed";
      try {
        await markReminderDelivered(occurrence.id, ownerId, channel, actionKey("delivered"));
      } catch {
        await failOccurrence(occurrence, generation, "delivery acknowledgement failed");
        if (isActiveOwner(generation)) {
          current.onFeedback?.(
            "Junban could not confirm reminder delivery. It will retry without reporting success.",
          );
          recordDiagnostic(
            "reminders",
            "Reminder delivery acknowledgement failed",
            { runtime: isTauri() ? "tauri" : "web" },
            "warn",
          );
        }
      }
    };

    const acquire = async (): Promise<boolean> => {
      try {
        const result = await acquireReminderOwner(ownerId, actionKey("acquire"));
        if (!mounted) {
          if (result.acquired) bestEffortRelease();
          return false;
        }
        if (!result.acquired || result.lease?.ownerId !== ownerId) {
          loseLease();
          return false;
        }
        const expiresAt = Date.parse(result.lease.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
          loseLease();
          return false;
        }
        ownsLease = true;
        leaseGeneration += 1;
        leaseExpiresAt = expiresAt;
        return true;
      } catch {
        recordDiagnostic(
          "reminders",
          "Reminder owner acquisition failed; a later catch-up signal will retry",
          undefined,
          "warn",
        );
        return false;
      }
    };

    const checkOnce = async (): Promise<void> => {
      if (!mounted) return;
      if (ownsLease && Date.now() >= leaseExpiresAt) loseLease();
      if (!ownsLease && !(await acquire())) return;
      const generation = leaseGeneration;
      if (!isActiveOwner(generation)) return;

      let occurrences: ReminderOccurrenceRow[];
      try {
        occurrences = await claimDueReminders(
          ownerId,
          actionKey("claim"),
          REMINDER_CLAIM_BATCH_SIZE,
        );
      } catch {
        recordDiagnostic(
          "reminders",
          "Due reminder claim failed; a later catch-up signal will retry",
          undefined,
          "warn",
        );
        return;
      }
      if (!isActiveOwner(generation)) return;
      for (const occurrence of occurrences) {
        if (!isActiveOwner(generation)) return;
        await deliverOccurrence(occurrence, generation);
      }
    };

    const triggerCheck = (): void => {
      if (!mounted) return;
      if (checking) {
        checkQueued = true;
        return;
      }
      checking = true;
      void (async () => {
        do {
          checkQueued = false;
          await checkOnce();
        } while (mounted && checkQueued);
      })().finally(() => {
        checking = false;
        if (mounted && checkQueued) triggerCheck();
      });
    };

    const renewLease = async (): Promise<void> => {
      if (!mounted || !ownsLease || renewalInFlight) return;
      renewalInFlight = true;
      const generation = leaseGeneration;
      try {
        const result = await renewReminderOwner(ownerId, actionKey("renew"));
        if (!isSameOwnerGeneration(generation)) return;
        if (!result.acquired || result.lease?.ownerId !== ownerId) {
          loseLease();
          return;
        }
        const expiresAt = Date.parse(result.lease.expiresAt);
        if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
          loseLease();
          return;
        }
        leaseExpiresAt = expiresAt;
        triggerCheck();
      } catch {
        if (mounted && ownsLease && Date.now() >= leaseExpiresAt) loseLease();
        recordDiagnostic(
          "reminders",
          "Reminder owner renewal failed; lease expiry remains authoritative",
          undefined,
          "warn",
        );
      } finally {
        renewalInFlight = false;
      }
    };

    const onVisibility = (): void => {
      if (document.visibilityState === "visible") triggerCheck();
    };
    const onOnline = (): void => triggerCheck();
    const onPageShow = (): void => triggerCheck();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("pageshow", onPageShow);
    const renewalTimer = globalThis.setInterval(
      () => void renewLease(),
      REMINDER_OWNER_LEASE_RENEWAL_INTERVAL_MS,
    );
    const fallbackTimer = globalThis.setInterval(triggerCheck, REMINDER_FALLBACK_CHECK_INTERVAL_MS);
    void listenForNativeReminderHeartbeats(() => triggerCheck()).then((unlisten) => {
      if (mounted) unlistenHeartbeat = unlisten;
      else unlisten();
    });
    triggerCheck();

    return () => {
      mounted = false;
      checkQueued = false;
      leaseGeneration += 1;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pageshow", onPageShow);
      globalThis.clearInterval(renewalTimer);
      globalThis.clearInterval(fallbackTimer);
      unlistenHeartbeat?.();
      if (ownsLease) bestEffortRelease();
      ownsLease = false;
    };
  }, [enabled]);
}
