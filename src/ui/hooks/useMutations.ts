/** Tab-local receipt tracking. Only explicitly prepared, fenced writes can be replayed. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CommittedEventDto, MutationResponse } from "../api/client";
import { ApiError, NetworkError, generateOperationId, verifyMutationReceipt } from "../api/client";

export const UNCONFIRMED_SAVE =
  "Couldn’t confirm the save. It may have gone through. Check the list before trying again.";

export const BUSY_NOT_SAVED = "Junban is busy, so nothing was saved. Try again in a moment.";

// Keep only a short, conservative portion of the owner's 30-day receipt window.
const RETAIN_MS = 5 * 60_000;
const MAX_TRACKED_SAVES = 32;
class SaveLimitError extends Error {}

export type MutationScope = string;
export type MutationOutcome =
  | { status: "confirmed"; operationId: string; receipt: MutationResponse }
  | { status: "outcome-unknown"; operationId: string }
  | { status: "rejected"; operationId: string; error: unknown };

export type MutationOperation =
  | { status: "pending" | "outcome-unknown"; canRetry: boolean }
  | { status: "confirmed"; canRetry: false; receipt: MutationResponse };

/** A missing retry is not proof of failure. Let the form unlock without discarding its text. */
export function useSaveRecovery(
  operation: MutationOperation | undefined,
  waiting: boolean,
  onConfirmed: (receipt: MutationResponse) => void,
  onUnavailable: () => void,
) {
  useEffect(() => {
    if (!waiting || operation?.status === "pending") return;
    if (operation?.status === "confirmed") onConfirmed(operation.receipt);
    else if (!operation?.canRetry) onUnavailable();
  }, [operation, waiting, onConfirmed, onUnavailable]);
}

export type ExecuteMutation = (
  operationId: string,
  expectedEventEpoch?: string,
) => Promise<MutationResponse>;

type Authority = {
  credential: number;
  epoch: string | null;
  streamOpened: boolean;
  accepting: boolean;
};
type Tracked = {
  operation: MutationOperation;
  authority: Authority;
  started: number;
  wallStart: number;
  replay?: ExecuteMutation;
  onConfirmed?: (receipt: MutationResponse, fromStream: boolean) => void;
  onExpired?: (operationId: string) => void;
  receive?: (receipt: MutationResponse | null) => void;
  expiry?: ReturnType<typeof setTimeout>;
};

type Options = {
  /** Caller owns the immutable body, target IDs, and action for this invocation. */
  replay?: boolean;
  scope?: MutationScope;
  onConfirmed?: Tracked["onConfirmed"];
  onExpired?: Tracked["onExpired"];
  onOutcomeUnknown?: (operationId: string) => void;
};

/**
 * Storage turned the write away before accepting it because its queue stayed full. Nothing ran, so
 * unlike other 5xx answers (`storage_unavailable` included) it is safe to retry with a fresh request.
 */
export function isBusy(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.code === "storage_busy";
}

export function isOutcomeUnknown(error: unknown): boolean {
  return (
    (error instanceof NetworkError && !error.aborted) ||
    (error instanceof ApiError &&
      !isBusy(error) &&
      (error.status === 408 || (error.status >= 500 && error.code !== "restart_required")))
  );
}

export function formatMutationError(error: unknown): string {
  if (error instanceof SaveLimitError) return error.message;
  if (isBusy(error)) return BUSY_NOT_SAVED;
  if (error instanceof ApiError) {
    if (error.status === 401) return "This link no longer works. Ask for a new connection link.";
    if (error.status === 403) return "This connection link doesn’t allow that change.";
    if (error.code === "event_reset_required") {
      return "Your tasks changed while you were editing. Check the list before trying again.";
    }
    if (error.code === "restart_required") return "Restart Junban before making changes.";
    if (error.status === 409)
      return "This change conflicts with a more recent one. Check the list.";
    if (error.fields) return "Not saved. Review the highlighted fields.";
  }
  return "Not saved. Check the change and try again.";
}

function scopeOf({ accepting, credential, epoch, streamOpened }: Authority): MutationScope | null {
  return accepting && streamOpened && epoch ? `${credential}:${epoch}` : null;
}

function timeRemaining(entry: Tracked): number {
  const elapsed = performance.now() - entry.started;
  const wallElapsed = Date.now() - entry.wallStart;
  if (elapsed < 0 || wallElapsed < 0) return 0;
  return Math.max(0, RETAIN_MS - Math.max(elapsed, wallElapsed));
}

export function useMutations(getAuthority: () => Authority) {
  const entries = useRef(new Map<string, Tracked>());
  const [operations, setOperations] = useState<Readonly<Record<string, MutationOperation>>>({});
  const mounted = useRef(true);

  const publish = useCallback(() => {
    if (!mounted.current) return;
    setOperations(
      Object.fromEntries(Array.from(entries.current, ([id, entry]) => [id, entry.operation])),
    );
  }, []);

  const forget = useCallback(
    (operationId: string, expired = false) => {
      const entry = entries.current.get(operationId);
      if (!entry || entry.operation.status === "pending") return;
      clearTimeout(entry.expiry);
      entries.current.delete(operationId);
      publish();
      if (expired) entry.onExpired?.(operationId);
    },
    [publish],
  );

  const invalidateReplay = useCallback(() => {
    if (!entries.current.size) return;
    for (const entry of entries.current.values()) {
      clearTimeout(entry.expiry);
      entry.receive?.(null);
    }
    entries.current.clear();
    publish();
  }, [publish]);

  useLayoutEffect(() => {
    mounted.current = true;
    const active = entries.current;
    return () => {
      mounted.current = false;
      for (const entry of active.values()) {
        clearTimeout(entry.expiry);
        entry.receive?.(null);
      }
      active.clear();
    };
  }, []);

  const dispatch = useCallback(
    async (
      operationId: string,
      entry: Tracked,
      epoch: string | undefined,
      execute: ExecuteMutation,
      options: Options,
      retry = false,
    ): Promise<MutationOutcome> => {
      const unknown: MutationOutcome = { status: "outcome-unknown", operationId };
      const stillCurrent = () => {
        const current = getAuthority();
        return (
          mounted.current &&
          entries.current.get(operationId) === entry &&
          current.accepting &&
          current.credential === entry.authority.credential &&
          (!entry.authority.epoch || current.epoch === entry.authority.epoch)
        );
      };
      entry.operation = { status: "pending", canRetry: false };
      publish();

      let receipt: MutationResponse;
      let streamed: MutationResponse | null = null;
      try {
        const signal = new Promise<MutationResponse | null>((resolve) => {
          entry.receive = (streamReceipt) => {
            streamed = streamReceipt;
            // Prepared forms only need the event; other writes may return extra fields.
            if (!streamReceipt || options.replay || retry) resolve(streamReceipt);
          };
        });
        const response = execute(operationId, epoch)
          .then((body) => verifyMutationReceipt(body, operationId))
          .catch((error: unknown) => {
            if (streamed) return streamed;
            throw error;
          });
        const result = await Promise.race([signal, response]);
        if (!result) return unknown; // The workspace was replaced.
        receipt = result;
      } catch (error) {
        const lostAuthority =
          error instanceof ApiError &&
          (error.status === 401 ||
            error.status === 403 ||
            error.code === "event_reset_required" ||
            error.code === "restart_required");
        const sameOwner = stillCurrent();
        // A replay refused as busy says nothing about the first attempt, so it stays unconfirmed.
        const ambiguous =
          isOutcomeUnknown(error) ||
          (error instanceof NetworkError && error.aborted) ||
          (retry && isBusy(error));
        if (!sameOwner || lostAuthority || !ambiguous) entry.replay = undefined;
        // A refusal of a replay does not prove the original dispatch was refused.
        if (!ambiguous && !retry) {
          if (entries.current.get(operationId) === entry) {
            entries.current.delete(operationId);
            publish();
          }
          return { status: "rejected", operationId, error };
        }
        if (entries.current.get(operationId) === entry) {
          entry.operation = { status: "outcome-unknown", canRetry: !!entry.replay };
          const remaining = timeRemaining(entry);
          if (remaining > 0) {
            entry.expiry = setTimeout(() => forget(operationId, true), remaining);
            if (!entry.replay) {
              entry.onExpired?.(operationId);
              entry.onExpired = undefined;
            }
            publish();
          } else {
            forget(operationId, true);
          }
        }
        if (sameOwner) options.onOutcomeUnknown?.(operationId);
        return unknown;
      } finally {
        entry.receive = undefined;
      }

      const sameOwner = stillCurrent();
      if (entries.current.get(operationId) === entry) {
        entries.current.delete(operationId);
        publish();
      }
      if (!sameOwner) return unknown;
      entry.onConfirmed?.(receipt, streamed !== null);
      return { status: "confirmed", operationId, receipt };
    },
    [forget, getAuthority, publish],
  );

  const run = useCallback(
    (execute: ExecuteMutation, options: Options = {}): Promise<MutationOutcome> => {
      const operationId = generateOperationId();
      const authority = getAuthority();
      const scope = scopeOf(authority);
      if (
        !mounted.current ||
        !authority.accepting ||
        (options.scope !== undefined && options.scope !== scope)
      ) {
        return Promise.resolve({
          status: "rejected",
          operationId,
          error: new ApiError("The workspace changed before dispatch.", {
            status: 409,
            code: "event_reset_required",
            requestId: "",
            retryable: false,
          }),
        });
      }
      // Backpressure before sending, never evict a form that already has a retry key.
      if (options.replay && entries.current.size >= MAX_TRACKED_SAVES) {
        return Promise.resolve({
          status: "rejected",
          operationId,
          error: new SaveLimitError(
            "Junban is keeping too many recent saves. Check your list and try again in a few minutes.",
          ),
        });
      }
      const entry: Tracked = {
        operation: { status: "pending", canRetry: false },
        authority,
        started: performance.now(),
        wallStart: Date.now(),
        replay: options.replay && scope ? execute : undefined,
        onConfirmed: options.onConfirmed,
        onExpired: options.onExpired,
      };
      entries.current.set(operationId, entry);
      return dispatch(
        operationId,
        entry,
        options.replay || options.scope ? (authority.epoch ?? undefined) : undefined,
        execute,
        options,
      );
    },
    [dispatch, getAuthority],
  );

  const retry = useCallback(
    async (
      operationId: string,
      onOutcomeUnknown?: (operationId: string) => void,
    ): Promise<MutationOutcome> => {
      const unknown: MutationOutcome = { status: "outcome-unknown", operationId };
      const entry = entries.current.get(operationId);
      if (!entry) return unknown;
      if (!timeRemaining(entry) || scopeOf(entry.authority) !== scopeOf(getAuthority())) {
        forget(operationId, true);
        return unknown;
      }
      if (entry.operation.status === "confirmed") {
        return { status: "confirmed", operationId, receipt: entry.operation.receipt };
      }
      if (entry.operation.status !== "outcome-unknown" || !entry.replay) return unknown;
      clearTimeout(entry.expiry);
      return dispatch(
        operationId,
        entry,
        entry.authority.epoch ?? undefined,
        entry.replay,
        { onOutcomeUnknown },
        true,
      );
    },
    [dispatch, forget, getAuthority],
  );

  const acceptCommit = useCallback(
    (event: CommittedEventDto, epoch: string) => {
      const entry = entries.current.get(event.operation_id);
      if (!entry || entry.operation.status === "confirmed") return;
      const current = getAuthority();
      if (
        !current.accepting ||
        current.epoch !== epoch ||
        current.credential !== entry.authority.credential ||
        (entry.authority.epoch !== null && entry.authority.epoch !== epoch)
      )
        return;
      const receipt = { event };
      if (entry.receive) {
        entry.receive(receipt);
      } else if (entry.operation.status === "outcome-unknown") {
        entry.operation = { status: "confirmed", canRetry: false, receipt };
        entry.authority = current;
        entry.replay = undefined;
        publish();
        entry.onConfirmed?.(receipt, true);
        entry.onConfirmed = undefined;
      }
    },
    [getAuthority, publish],
  );

  const getScope = useCallback(() => scopeOf(getAuthority()), [getAuthority]);
  return { operations, run, retry, forget, invalidateReplay, acceptCommit, getScope };
}
