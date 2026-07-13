import { useEffect, useRef } from "react";
import type { Task } from "../../core/types.js";
import {
  REMINDER_OWNER_ID_MAX_LENGTH,
  type ReminderDeliveryLeaseRow,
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
  RENDERER_SHUTDOWN_CANCELLATION_EVENT,
  RENDERER_SHUTDOWN_PREPARATION_EVENT,
  type RendererShutdownPreparationDetail,
} from "../native-lifecycle.js";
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
  /** Resolves after queue submission succeeds, never after the user's later toast action. */
  onToast: (task: ReminderTask) => void | Promise<void>;
  /** Resolves only after playback was accepted; rejects when playback fails. */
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

interface AcceptedOccurrence {
  occurrenceId: string;
  channels: string[];
  acknowledgementKey: string;
}

interface PendingFailureAcknowledgement {
  occurrence: ReminderOccurrenceRow;
  reason: string;
  acknowledgementKey: string;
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

/**
 * Convert a server-authored lease TTL into a conservative local monotonic
 * deadline. The request start (not response arrival) is used so transport time
 * is charged against the lease. Client wall-clock time is never involved.
 */
export function reminderLeaseMonotonicDeadline(
  lease: Pick<ReminderDeliveryLeaseRow, "updatedAt" | "expiresAt">,
  requestStartedAt: number,
  observedAt = performance.now(),
): number | null {
  const updatedAt = Date.parse(lease.updatedAt);
  const expiresAt = Date.parse(lease.expiresAt);
  const ttl = expiresAt - updatedAt;
  if (
    !Number.isFinite(requestStartedAt) ||
    !Number.isFinite(observedAt) ||
    !Number.isFinite(ttl) ||
    ttl <= 0
  ) {
    return null;
  }
  const deadline = requestStartedAt + ttl;
  return Number.isFinite(deadline) && deadline > observedAt ? deadline : null;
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
  // Retain logical identities and accepted outcomes across effect restarts
  // (for example, settings authority temporarily becoming unavailable). They
  // intentionally disappear only when this renderer process/hook is replaced.
  const actionSequenceRef = useRef(0);
  const pendingClaimKeyRef = useRef<string | null>(null);
  const pendingReleaseKeyRef = useRef<string | null>(null);
  const releasePendingRef = useRef<Promise<void> | null>(null);
  const acceptedOccurrencesRef = useRef(new Map<string, AcceptedOccurrence>());
  const pendingFailureAcknowledgementsRef = useRef(
    new Map<string, PendingFailureAcknowledgement>(),
  );

  useEffect(() => {
    if (!enabled) return;

    const ownerId = ownerIdRef.current!;
    let mounted = true;
    let paused = false;
    let ownsLease = false;
    // A conservative local deadline may pass while the backend still regards
    // this owner as live. Retain that possibility until a backend response or
    // explicit release proves otherwise, so native preparation still releases.
    let mayOwnLease = false;
    let leaseGeneration = 0;
    let leaseDeadline = 0;
    let checkQueued = false;
    let checkPending: Promise<void> | null = null;
    let renewalInFlight = false;
    let preparationPending: Promise<void> | null = null;
    let cancellationPending: Promise<void> | null = null;
    let unlistenHeartbeat: (() => void) | null = null;
    const acceptedOccurrences = acceptedOccurrencesRef.current;
    const pendingFailureAcknowledgements = pendingFailureAcknowledgementsRef.current;

    const actionKey = (action: string): string =>
      `${ownerId}:${action}:${(actionSequenceRef.current += 1).toString(36)}`;

    const loseLease = (backendConfirmed = false): void => {
      if (backendConfirmed) mayOwnLease = false;
      if (!ownsLease) return;
      ownsLease = false;
      leaseDeadline = 0;
      leaseGeneration += 1;
    };

    const isSameOwnerGeneration = (generation: number): boolean =>
      mounted && ownsLease && generation === leaseGeneration;

    const isActiveOwner = (generation: number): boolean => {
      if (!isSameOwnerGeneration(generation)) return false;
      if (performance.now() < leaseDeadline) return true;
      loseLease();
      return false;
    };

    const bestEffortRelease = (): void => {
      if (releasePendingRef.current) return;
      pendingReleaseKeyRef.current ??= actionKey("release");
      const releaseKey = pendingReleaseKeyRef.current;
      const release = releaseReminderOwner(ownerId, releaseKey)
        .then(() => {
          if (pendingReleaseKeyRef.current === releaseKey) pendingReleaseKeyRef.current = null;
        })
        .catch(() => undefined);
      const tracked = release.finally(() => {
        if (releasePendingRef.current === tracked) releasePendingRef.current = null;
      });
      releasePendingRef.current = tracked;
      void tracked;
    };

    const emitFeedback = (generation: number, message: string): void => {
      if (!isActiveOwner(generation)) return;
      latest.current.onFeedback?.(message);
    };

    const failOccurrence = async (
      occurrence: ReminderOccurrenceRow,
      generation: number,
      reason: string,
    ): Promise<boolean> => {
      if (!isActiveOwner(generation)) return false;
      let pending = pendingFailureAcknowledgements.get(occurrence.id);
      if (!pending) {
        pending = {
          occurrence,
          reason,
          acknowledgementKey: actionKey("failed"),
        };
        pendingFailureAcknowledgements.set(occurrence.id, pending);
      }
      try {
        if (!isActiveOwner(generation)) return false;
        await markReminderFailed(
          occurrence.id,
          ownerId,
          pending.reason,
          pending.acknowledgementKey,
        );
        if (!isActiveOwner(generation)) return false;
        pendingFailureAcknowledgements.delete(occurrence.id);
        return true;
      } catch {
        if (isActiveOwner(generation)) {
          recordDiagnostic(
            "reminders",
            "Reminder failure state could not be recorded; claim expiry remains authoritative",
            { ownerActive: true },
            "warn",
          );
        }
        return false;
      }
    };

    const retainAcceptedChannel = (
      occurrence: ReminderOccurrenceRow,
      channel: string,
    ): AcceptedOccurrence => {
      let accepted = acceptedOccurrences.get(occurrence.id);
      if (!accepted) {
        accepted = {
          occurrenceId: occurrence.id,
          channels: [],
          acknowledgementKey: actionKey("delivered"),
        };
        acceptedOccurrences.set(occurrence.id, accepted);
      }
      if (!accepted.channels.includes(channel)) accepted.channels.push(channel);
      return accepted;
    };

    const acknowledgeAccepted = async (
      accepted: AcceptedOccurrence,
      generation: number,
    ): Promise<boolean> => {
      if (!isActiveOwner(generation)) return false;
      const channel = accepted.channels.join("+");
      try {
        if (!isActiveOwner(generation)) return false;
        await markReminderDelivered(
          accepted.occurrenceId,
          ownerId,
          channel,
          accepted.acknowledgementKey,
        );
        if (!isActiveOwner(generation)) return false;
        acceptedOccurrences.delete(accepted.occurrenceId);
        return true;
      } catch {
        if (isActiveOwner(generation)) {
          emitFeedback(
            generation,
            "Junban could not confirm reminder delivery. It will retry only the acknowledgement.",
          );
          if (isActiveOwner(generation)) {
            recordDiagnostic(
              "reminders",
              "Reminder delivery acknowledgement failed; accepted channels will not repeat",
              { runtime: isTauri() ? "tauri" : "web" },
              "warn",
            );
          }
        }
        return false;
      }
    };

    const deliverOccurrence = async (
      occurrence: ReminderOccurrenceRow,
      generation: number,
    ): Promise<void> => {
      const retained = acceptedOccurrences.get(occurrence.id);
      if (retained) {
        await acknowledgeAccepted(retained, generation);
        isActiveOwner(generation);
        return;
      }
      const pendingFailure = pendingFailureAcknowledgements.get(occurrence.id);
      if (pendingFailure) {
        await failOccurrence(pendingFailure.occurrence, generation, pendingFailure.reason);
        isActiveOwner(generation);
        return;
      }

      let task: Task;
      try {
        task = await getTask(occurrence.taskId);
      } catch {
        if (!isActiveOwner(generation)) return;
        await failOccurrence(occurrence, generation, "task validation unavailable");
        isActiveOwner(generation);
        return;
      }
      if (!isActiveOwner(generation)) return;
      if (!isCurrentOccurrence(task, occurrence)) {
        await failOccurrence(occurrence, generation, "stale reminder occurrence");
        isActiveOwner(generation);
        return;
      }

      const current = latest.current;
      let attemptedChannels = 0;
      const channelFailures: string[] = [];
      let accepted: AcceptedOccurrence | null = null;
      const accept = (channel: string): void => {
        accepted = retainAcceptedChannel(occurrence, channel);
      };

      if (current.settings.system) {
        attemptedChannels += 1;
        if (!isActiveOwner(generation)) return;
        if (isTauri()) {
          let status: Awaited<ReturnType<typeof getNativeNotificationStatus>> | null = null;
          try {
            status = await getNativeNotificationStatus();
          } catch {
            channelFailures.push("native-status");
          }
          if (!isActiveOwner(generation)) return;
          if (
            status?.available &&
            status.permission === "granted" &&
            canUseNativePayload(occurrence, task)
          ) {
            try {
              if (!isActiveOwner(generation)) return;
              await deliverNativeReminder({
                occurrenceId: occurrence.id,
                taskId: task.id,
                title: task.title,
              });
              const stillActive = isActiveOwner(generation);
              // Resolution means the external channel accepted the request. Keep
              // that fact even if ownership changed during the await so this
              // process never invokes the channel again.
              accept("native");
              if (!stillActive) return;
            } catch {
              if (!isActiveOwner(generation)) return;
              channelFailures.push("native");
            }
          } else if (status) {
            channelFailures.push(status.permission === "denied" ? "system-denied" : "system");
          } else if (!channelFailures.includes("native-status")) {
            channelFailures.push("system");
          }
        } else if (typeof Notification === "undefined") {
          channelFailures.push("system");
        } else if (Notification.permission === "granted") {
          try {
            if (!isActiveOwner(generation)) return;
            new Notification("Junban Reminder", { body: task.title });
            accept("web");
          } catch {
            if (!isActiveOwner(generation)) return;
            channelFailures.push("web");
          }
        } else {
          channelFailures.push(Notification.permission === "denied" ? "system-denied" : "system");
        }
      }

      if (current.settings.toast) {
        attemptedChannels += 1;
        try {
          if (!isActiveOwner(generation)) return;
          await current.onToast({ id: task.id, title: task.title });
          const stillActive = isActiveOwner(generation);
          accept("toast");
          if (!stillActive) return;
        } catch {
          if (!isActiveOwner(generation)) return;
          channelFailures.push("toast");
        }
      }

      if (current.settings.sound) {
        attemptedChannels += 1;
        try {
          if (!isActiveOwner(generation)) return;
          await current.onSound();
          const stillActive = isActiveOwner(generation);
          accept("sound");
          if (!stillActive) return;
        } catch {
          if (!isActiveOwner(generation)) return;
          channelFailures.push("sound");
        }
      }

      if (!isActiveOwner(generation)) return;
      if (!accepted && attemptedChannels === 0) {
        accepted = retainAcceptedChannel(occurrence, "suppressed");
      }

      if (!accepted) {
        await failOccurrence(occurrence, generation, "all enabled notification channels failed");
        if (!isActiveOwner(generation)) return;
        emitFeedback(generation, "Reminder delivery failed. Junban will retry automatically.");
        if (isActiveOwner(generation)) {
          recordDiagnostic(
            "reminders",
            "Every enabled reminder channel failed and was queued for bounded retry",
            { runtime: isTauri() ? "tauri" : "web", failedChannelCount: channelFailures.length },
            "warn",
          );
        }
        return;
      }

      if (channelFailures.length > 0 && isActiveOwner(generation)) {
        recordDiagnostic(
          "reminders",
          "Some reminder channels failed; only accepted channels will be acknowledged",
          {
            runtime: isTauri() ? "tauri" : "web",
            failedChannelCount: channelFailures.length,
            acceptedChannelCount: accepted.channels.length,
          },
          "warn",
        );
      }

      await acknowledgeAccepted(accepted, generation);
      isActiveOwner(generation);
    };

    const applyLease = (
      result: Awaited<ReturnType<typeof acquireReminderOwner>>,
      requestStartedAt: number,
    ): boolean => {
      if (!result.acquired || result.lease?.ownerId !== ownerId) {
        loseLease(true);
        return false;
      }
      const deadline = reminderLeaseMonotonicDeadline(result.lease, requestStartedAt);
      if (deadline === null) {
        // The backend may still own a malformed/transport-delayed lease. Keep
        // mayOwnLease true so preparation explicitly releases it.
        mayOwnLease = true;
        loseLease();
        return false;
      }
      ownsLease = true;
      mayOwnLease = true;
      leaseGeneration += 1;
      leaseDeadline = deadline;
      return true;
    };

    const acquire = async (): Promise<boolean> => {
      try {
        // An effect restart reuses the logical owner. Join its prior best-effort
        // release so that request cannot race and delete the newly acquired lease.
        await releasePendingRef.current;
        if (!mounted) return false;
        const acquireKey = actionKey("acquire");
        const requestStartedAt = performance.now();
        const result = await acquireReminderOwner(ownerId, acquireKey);
        if (!mounted) {
          if (result.acquired && result.lease?.ownerId === ownerId) bestEffortRelease();
          return false;
        }
        return applyLease(result, requestStartedAt);
      } catch {
        if (mounted) {
          recordDiagnostic(
            "reminders",
            "Reminder owner acquisition failed; a later catch-up signal will retry",
            undefined,
            "warn",
          );
        }
        return false;
      }
    };

    const retryPendingAcknowledgements = async (generation: number): Promise<boolean> => {
      for (const pending of [...pendingFailureAcknowledgements.values()]) {
        if (!isActiveOwner(generation)) return false;
        await failOccurrence(pending.occurrence, generation, pending.reason);
        if (!isActiveOwner(generation)) return false;
      }
      for (const accepted of [...acceptedOccurrences.values()]) {
        if (!isActiveOwner(generation)) return false;
        await acknowledgeAccepted(accepted, generation);
        if (!isActiveOwner(generation)) return false;
      }
      return pendingFailureAcknowledgements.size === 0 && acceptedOccurrences.size === 0;
    };

    const checkOnce = async (): Promise<void> => {
      if (!mounted || paused) return;
      if (ownsLease && !isActiveOwner(leaseGeneration)) return;
      if (!ownsLease) {
        const acquired = await acquire();
        if (!mounted || !acquired) return;
      }
      const generation = leaseGeneration;
      if (!isActiveOwner(generation)) return;

      // Retry retained outcomes first, but still claim while one is unresolved.
      // The backend may need to return/re-establish that same owner's active
      // occurrence before its delivered acknowledgement can succeed.
      await retryPendingAcknowledgements(generation);
      if (!isActiveOwner(generation)) return;

      let occurrences: ReminderOccurrenceRow[];
      pendingClaimKeyRef.current ??= actionKey("claim");
      const claimKey = pendingClaimKeyRef.current;
      try {
        if (!isActiveOwner(generation)) return;
        occurrences = await claimDueReminders(ownerId, claimKey, REMINDER_CLAIM_BATCH_SIZE);
      } catch {
        if (isActiveOwner(generation)) {
          recordDiagnostic(
            "reminders",
            "Due reminder claim failed; the same logical claim will retry",
            undefined,
            "warn",
          );
        }
        return;
      }
      if (!isActiveOwner(generation)) return;
      // Rotate only after an unambiguous response. A lost response retains this
      // exact key so the gateway can replay the committed claim.
      pendingClaimKeyRef.current = null;
      for (const occurrence of occurrences) {
        if (!isActiveOwner(generation)) return;
        await deliverOccurrence(occurrence, generation);
        if (!isActiveOwner(generation)) return;
      }
    };

    const runChecks = (): Promise<void> => {
      if (!mounted || paused) return Promise.resolve();
      if (checkPending) {
        checkQueued = true;
        return checkPending;
      }

      const operation = (async () => {
        do {
          checkQueued = false;
          await checkOnce();
        } while (mounted && !paused && checkQueued);
      })();
      checkPending = operation.finally(() => {
        checkPending = null;
        if (mounted && !paused && checkQueued) void runChecks();
      });
      return checkPending;
    };

    const triggerCheck = (): void => {
      if (!mounted || paused) return;
      void runChecks();
    };

    const renewLease = async (): Promise<void> => {
      if (!mounted || paused || !ownsLease || renewalInFlight) return;
      renewalInFlight = true;
      const generation = leaseGeneration;
      const requestStartedAt = performance.now();
      try {
        if (!isActiveOwner(generation)) return;
        const result = await renewReminderOwner(ownerId, actionKey("renew"));
        if (!isSameOwnerGeneration(generation)) return;
        if (!result.acquired || result.lease?.ownerId !== ownerId) {
          loseLease(true);
          return;
        }
        const deadline = reminderLeaseMonotonicDeadline(result.lease, requestStartedAt);
        if (deadline === null) {
          loseLease();
          return;
        }
        leaseDeadline = deadline;
        triggerCheck();
      } catch {
        if (mounted && ownsLease && performance.now() >= leaseDeadline) loseLease();
        if (mounted) {
          recordDiagnostic(
            "reminders",
            "Reminder owner renewal failed; lease expiry remains authoritative",
            undefined,
            "warn",
          );
        }
      } finally {
        renewalInFlight = false;
      }
    };

    const prepareForShutdown = (): Promise<void> => {
      if (preparationPending) return preparationPending;
      // Pause synchronously at event dispatch so no later trigger can begin a
      // claim while the native lifecycle is collecting joined promises.
      paused = true;
      checkQueued = false;
      const preparation = (async () => {
        let drainError: unknown;
        try {
          await checkPending;
          if (!mounted) return;
          if (acceptedOccurrences.size > 0 || pendingFailureAcknowledgements.size > 0) {
            const generation = leaseGeneration;
            if (!isActiveOwner(generation)) {
              throw new Error("Reminder delivery lost its owner before acknowledgement");
            }
            await retryPendingAcknowledgements(generation);
            if (acceptedOccurrences.size > 0 || pendingFailureAcknowledgements.size > 0) {
              throw new Error("Reminder delivery acknowledgement is still pending");
            }
          }
        } catch (error) {
          drainError = error;
        }

        let releaseError: unknown;
        if (mounted && mayOwnLease) {
          pendingReleaseKeyRef.current ??= actionKey("release");
          try {
            await releaseReminderOwner(ownerId, pendingReleaseKeyRef.current);
            if (mounted) {
              pendingReleaseKeyRef.current = null;
              loseLease(true);
            }
          } catch (error) {
            releaseError = error;
            recordDiagnostic(
              "reminders",
              "Reminder owner release failed during native shutdown preparation",
              undefined,
              "error",
            );
          }
        }

        if (drainError && releaseError) {
          throw new AggregateError(
            [drainError, releaseError],
            "Reminder delivery drain and owner release failed",
          );
        }
        if (drainError) throw drainError;
        if (releaseError) throw releaseError;
      })();
      preparationPending = preparation.finally(() => {
        preparationPending = null;
      });
      return preparationPending;
    };

    const cancelShutdownPreparation = (): Promise<void> => {
      if (cancellationPending) return cancellationPending;
      const preparation = preparationPending;
      const cancellation = (async () => {
        await preparation?.catch(() => undefined);
        if (!mounted) return;
        paused = false;
        await runChecks();
      })();
      cancellationPending = cancellation.finally(() => {
        cancellationPending = null;
      });
      return cancellationPending;
    };

    const onShutdownPreparation = (event: Event): void => {
      const detail = (event as CustomEvent<RendererShutdownPreparationDetail>).detail;
      if (!detail || typeof detail.waitUntil !== "function") return;
      detail.waitUntil(prepareForShutdown());
    };
    const onShutdownCancellation = (event: Event): void => {
      const detail = (event as CustomEvent<RendererShutdownPreparationDetail>).detail;
      if (!detail || typeof detail.waitUntil !== "function") return;
      detail.waitUntil(cancelShutdownPreparation());
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") triggerCheck();
    };
    const onOnline = (): void => triggerCheck();
    const onPageShow = (): void => triggerCheck();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener(RENDERER_SHUTDOWN_PREPARATION_EVENT, onShutdownPreparation);
    window.addEventListener(RENDERER_SHUTDOWN_CANCELLATION_EVENT, onShutdownCancellation);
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
      paused = true;
      checkQueued = false;
      leaseGeneration += 1;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener(RENDERER_SHUTDOWN_PREPARATION_EVENT, onShutdownPreparation);
      window.removeEventListener(RENDERER_SHUTDOWN_CANCELLATION_EVENT, onShutdownCancellation);
      globalThis.clearInterval(renewalTimer);
      globalThis.clearInterval(fallbackTimer);
      unlistenHeartbeat?.();
      if (mayOwnLease) bestEffortRelease();
      ownsLease = false;
    };
  }, [enabled]);
}
