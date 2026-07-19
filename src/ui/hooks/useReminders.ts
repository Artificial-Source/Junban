import { useEffect, useRef } from "react";
import type { Task } from "../../core/types.js";
import {
  REMINDER_OWNER_ID_MAX_LENGTH,
  type ReminderDeliveryLeaseRow,
  type ReminderOccurrenceRow,
} from "../../storage/interface.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { generateId, generateOperationIdentity } from "../../utils/ids.js";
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
  /** Exact persisted volume associated with this batch, when sound is enabled. */
  soundVolume?: number;
}

export interface ReminderTask {
  id: string;
  title: string;
}

interface UseRemindersOptions {
  /** Returns one freshly persisted, validated channel snapshot for each batch. */
  refreshSettings: () => Promise<ReminderDeliverySettings>;
  /** Resolves after queue submission succeeds, never after the user's later toast action. */
  onToast: (task: ReminderTask) => void | Promise<void>;
  /** Resolves only after playback for this exact batch snapshot was accepted. */
  onSound: (settings: ReminderDeliverySettings) => void | Promise<void>;
  onFeedback?: (message: string) => void;
  enabled?: boolean;
}

interface LatestOptions {
  refreshSettings: UseRemindersOptions["refreshSettings"];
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
 * deadline. The request start (not response arrival) is used so active
 * transport time is charged against the lease. Client and server wall-clock
 * timestamps are never compared.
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

interface ReminderLeaseRequestStart {
  monotonic: number;
  wall: number;
}

interface ReminderLeaseLocalValidity {
  deadline: number;
  observedWall: number;
  wallDuration: number;
}

function captureReminderLeaseRequestStart(): ReminderLeaseRequestStart {
  // Read wall time first so a suspension between these reads is charged rather
  // than allowing frozen monotonic time to hide it.
  const wall = Date.now();
  const monotonic = performance.now();
  return { monotonic, wall };
}

function reminderLeaseLocalValidity(
  lease: Pick<ReminderDeliveryLeaseRow, "updatedAt" | "expiresAt">,
  requestStartedAt: ReminderLeaseRequestStart,
): ReminderLeaseLocalValidity | null {
  const observedAt = performance.now();
  const observedWall = Date.now();
  const updatedAt = Date.parse(lease.updatedAt);
  const expiresAt = Date.parse(lease.expiresAt);
  const ttl = expiresAt - updatedAt;
  const monotonicElapsed = observedAt - requestStartedAt.monotonic;
  const wallElapsed = observedWall - requestStartedAt.wall;
  const deadline = reminderLeaseMonotonicDeadline(lease, requestStartedAt.monotonic, observedAt);
  const wallDuration = ttl - wallElapsed;
  if (
    deadline === null ||
    !Number.isFinite(requestStartedAt.wall) ||
    !Number.isFinite(observedWall) ||
    !Number.isFinite(monotonicElapsed) ||
    monotonicElapsed < 0 ||
    monotonicElapsed >= ttl ||
    !Number.isFinite(wallElapsed) ||
    wallElapsed < 0 ||
    wallElapsed >= ttl ||
    !Number.isFinite(wallDuration) ||
    wallDuration <= 0
  ) {
    return null;
  }
  return { deadline, observedWall, wallDuration };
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
  refreshSettings,
  onToast,
  onSound,
  onFeedback,
  enabled = true,
}: UseRemindersOptions): void {
  const latest = useRef<LatestOptions>({ refreshSettings, onToast, onSound, onFeedback });
  latest.current = { refreshSettings, onToast, onSound, onFeedback };
  const ownerIdRef = useRef<string | null>(null);
  ownerIdRef.current ??= createReminderOwnerId();
  // Retain logical identities and accepted outcomes across effect restarts
  // (for example, settings authority temporarily becoming unavailable). They
  // intentionally disappear only when this renderer process/hook is replaced.
  const pendingAcquireKeyRef = useRef<string | null>(null);
  const pendingRenewalKeyRef = useRef<string | null>(null);
  const pendingClaimKeyRef = useRef<string | null>(null);
  const pendingReleaseKeyRef = useRef<string | null>(null);
  const releasePendingRef = useRef<Promise<
    Awaited<ReturnType<typeof releaseReminderOwner>>
  > | null>(null);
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
    let leaseObservedWall = 0;
    let leaseWallDuration = 0;
    let authoritySignalSequence = 0;
    let checkQueued = false;
    let checkPending: Promise<void> | null = null;
    let renewalInFlight = false;
    let preparationPending: Promise<void> | null = null;
    let cancellationPending: Promise<void> | null = null;
    let unlistenHeartbeat: (() => void) | null = null;
    const acceptedOccurrences = acceptedOccurrencesRef.current;
    const pendingFailureAcknowledgements = pendingFailureAcknowledgementsRef.current;

    const loseLease = (backendConfirmed = false): void => {
      if (backendConfirmed) mayOwnLease = false;
      if (!ownsLease) return;
      ownsLease = false;
      leaseDeadline = 0;
      leaseObservedWall = 0;
      leaseWallDuration = 0;
      leaseGeneration += 1;
    };

    const invalidateLocalAuthority = (): void => {
      authoritySignalSequence += 1;
      loseLease();
    };

    const isSameOwnerGeneration = (generation: number): boolean =>
      mounted && ownsLease && generation === leaseGeneration;

    const isActiveOwner = (generation: number): boolean => {
      if (!isSameOwnerGeneration(generation)) return false;
      const monotonicNow = performance.now();
      const wallNow = Date.now();
      const wallElapsed = wallNow - leaseObservedWall;
      if (
        Number.isFinite(monotonicNow) &&
        monotonicNow < leaseDeadline &&
        Number.isFinite(wallElapsed) &&
        wallElapsed >= 0 &&
        wallElapsed < leaseWallDuration
      ) {
        return true;
      }
      loseLease();
      return false;
    };

    const attemptPendingRelease = (): Promise<Awaited<ReturnType<typeof releaseReminderOwner>>> => {
      if (releasePendingRef.current) return releasePendingRef.current;
      pendingReleaseKeyRef.current ??= generateOperationIdentity();
      const releaseKey = pendingReleaseKeyRef.current;
      const release = releaseReminderOwner(ownerId, releaseKey).then((outcome) => {
        if (!outcome || typeof outcome.released !== "boolean") {
          throw new Error("Reminder owner release returned an invalid result");
        }
        if (pendingReleaseKeyRef.current === releaseKey) {
          pendingReleaseKeyRef.current = null;
          loseLease(true);
        }
        return outcome;
      });
      const tracked = release.finally(() => {
        if (releasePendingRef.current === tracked) releasePendingRef.current = null;
      });
      releasePendingRef.current = tracked;
      return tracked;
    };

    const bestEffortRelease = (): void => {
      void attemptPendingRelease().catch(() => undefined);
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
          acknowledgementKey: generateOperationIdentity(),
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
          acknowledgementKey: generateOperationIdentity(),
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
      batchSettings: ReminderDeliverySettings,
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

      if (batchSettings.system) {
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

      if (batchSettings.toast) {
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

      if (batchSettings.sound) {
        attemptedChannels += 1;
        try {
          if (!isActiveOwner(generation)) return;
          await current.onSound(batchSettings);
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
      requestStartedAt: ReminderLeaseRequestStart,
    ): boolean => {
      if (!result.acquired || result.lease?.ownerId !== ownerId) {
        loseLease(true);
        return false;
      }
      const validity = reminderLeaseLocalValidity(result.lease, requestStartedAt);
      if (!validity) {
        // The backend may still own a malformed/transport-delayed lease. Keep
        // mayOwnLease true so preparation explicitly releases it.
        mayOwnLease = true;
        loseLease();
        return false;
      }
      ownsLease = true;
      mayOwnLease = true;
      leaseGeneration += 1;
      leaseDeadline = validity.deadline;
      leaseObservedWall = validity.observedWall;
      leaseWallDuration = validity.wallDuration;
      return true;
    };

    const acquire = async (): Promise<boolean> => {
      try {
        // An effect restart or canceled shutdown reuses the logical owner. Any
        // ambiguous release must first replay with its retained identity. Only
        // an unambiguous response permits this owner to acquire again.
        if (pendingReleaseKeyRef.current || releasePendingRef.current) {
          await attemptPendingRelease();
        }
        if (!mounted || paused) return false;
        pendingAcquireKeyRef.current ??= generateOperationIdentity();
        const acquireKey = pendingAcquireKeyRef.current;
        const requestSignalSequence = authoritySignalSequence;
        const requestStartedAt = captureReminderLeaseRequestStart();
        const result = await acquireReminderOwner(ownerId, acquireKey);
        // The response settles this logical acquisition, even if a lifecycle
        // signal makes it too stale to use for local authority.
        if (pendingAcquireKeyRef.current === acquireKey) pendingAcquireKeyRef.current = null;
        if (!mounted) {
          if (result.acquired && result.lease?.ownerId === ownerId) bestEffortRelease();
          return false;
        }
        if (requestSignalSequence !== authoritySignalSequence) {
          // The response may describe a pre-sleep acquisition whose delivery
          // was delayed until after a resume signal. Treat it as potentially
          // owned, but require one more backend round trip before any effect.
          if (result.acquired && result.lease?.ownerId === ownerId) mayOwnLease = true;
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

      let batchSettings: ReminderDeliverySettings;
      try {
        batchSettings = await latest.current.refreshSettings();
      } catch {
        // SettingsContext exposes the accessible failure alert and withholds its
        // authority gate. Independently stop this batch before acquiring,
        // claiming, or invoking an external channel.
        return;
      }
      if (!mounted || paused) return;

      if (ownsLease && !isActiveOwner(leaseGeneration)) return;
      if (!ownsLease) {
        const acquired = await acquire();
        if (!mounted || paused || !acquired) return;
      }
      const generation = leaseGeneration;
      if (!isActiveOwner(generation)) return;

      // Retry retained outcomes first, but still claim while one is unresolved.
      // The backend may need to return/re-establish that same owner's active
      // occurrence before its delivered acknowledgement can succeed.
      await retryPendingAcknowledgements(generation);
      if (!isActiveOwner(generation)) return;

      let occurrences: ReminderOccurrenceRow[];
      pendingClaimKeyRef.current ??= generateOperationIdentity();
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
        await deliverOccurrence(occurrence, generation, batchSettings);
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
      try {
        if (!isActiveOwner(generation)) return;
        pendingRenewalKeyRef.current ??= generateOperationIdentity();
        const renewalKey = pendingRenewalKeyRef.current;
        const requestStartedAt = captureReminderLeaseRequestStart();
        const result = await renewReminderOwner(ownerId, renewalKey);
        // Rotate only after the backend response settles this renewal. A
        // rejected request retains the exact key for the next lease tick.
        if (pendingRenewalKeyRef.current === renewalKey) pendingRenewalKeyRef.current = null;
        if (!isSameOwnerGeneration(generation)) return;
        if (!result.acquired || result.lease?.ownerId !== ownerId) {
          loseLease(true);
          return;
        }
        const validity = reminderLeaseLocalValidity(result.lease, requestStartedAt);
        if (!validity) {
          loseLease();
          return;
        }
        // A legitimate backend renewal can outlive the prior local window while
        // its response is in flight. Fail closed instead of reviving an expired
        // generation; the next check must reacquire authoritatively.
        if (!isActiveOwner(generation)) return;
        leaseDeadline = validity.deadline;
        leaseObservedWall = validity.observedWall;
        leaseWallDuration = validity.wallDuration;
        triggerCheck();
      } catch {
        if (mounted && ownsLease) isActiveOwner(leaseGeneration);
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
          if (acceptedOccurrences.size > 0 || pendingFailureAcknowledgements.size > 0) {
            const generation = leaseGeneration;
            if (!mounted || !isActiveOwner(generation)) {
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
        if (mayOwnLease || pendingReleaseKeyRef.current || releasePendingRef.current) {
          try {
            await attemptPendingRelease();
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
        // A lost release response is resolved with the same identity while the
        // worker remains paused. Reacquisition cannot race an old release that
        // might otherwise delete the newly acquired same-owner lease.
        if (pendingReleaseKeyRef.current || releasePendingRef.current) {
          await attemptPendingRelease();
        }
        if (!mounted) return;
        invalidateLocalAuthority();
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
    const triggerAuthoritativeCheck = (): void => {
      if (!mounted || paused) return;
      // Resume-like signals may be the first JavaScript execution after OS sleep
      // while performance.now() was frozen. Invalidate synchronously so every
      // continuation must obtain a fresh backend lease before another effect.
      invalidateLocalAuthority();
      triggerCheck();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") triggerAuthoritativeCheck();
    };
    const onOnline = (): void => triggerAuthoritativeCheck();
    const onPageShow = (): void => triggerAuthoritativeCheck();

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
    void listenForNativeReminderHeartbeats(() => triggerAuthoritativeCheck()).then((unlisten) => {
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
