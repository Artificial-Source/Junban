/** Tab-local receipt tracking. Only explicitly prepared, fenced writes can be replayed. */
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { MutationResponse } from "../api/client";
import { ApiError, NetworkError, generateOperationId, isCommittedEvent } from "../api/client";

export const UNCONFIRMED_SAVE =
  "Couldn’t confirm the save. It may have gone through. Check the list before trying again.";

// Keep only a short, conservative portion of the owner's 30-day receipt window.
const RETAIN_MS = 5 * 60_000;

export type MutationScope = string;
export type MutationOutcome =
  | { status: "confirmed"; operationId: string; receipt: MutationResponse }
  | { status: "outcome-unknown"; operationId: string }
  | { status: "rejected"; operationId: string; error: unknown };

export type MutationOperation = {
  status: "pending" | "outcome-unknown";
  canRetry: boolean;
};

export type ExecuteMutation = (
  operationId: string,
  expectedEventEpoch?: string,
) => Promise<MutationResponse>;

type Authority = { credential: number; epoch: string | null; accepting: boolean };
type Replay = {
  authority: Authority;
  execute: ExecuteMutation;
  onConfirmed?: (receipt: MutationResponse) => void;
};
type Tracked = {
  status: MutationOperation["status"];
  started: number;
  wallStart: number;
  replay?: Replay;
  expiry?: ReturnType<typeof setTimeout>;
};

type Options = {
  /** Caller owns the immutable body, target IDs, and action for this invocation. */
  replay?: boolean;
  scope?: MutationScope;
  onConfirmed?: (receipt: MutationResponse) => void;
  onOutcomeUnknown?: (operationId: string) => void;
};

export function isOutcomeUnknown(error: unknown): boolean {
  return (
    (error instanceof NetworkError && !error.aborted) ||
    (error instanceof ApiError &&
      (error.status === 408 || (error.status >= 500 && error.code !== "restart_required")))
  );
}

export function formatMutationError(error: unknown): string {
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

function scopeOf({ accepting, credential, epoch }: Authority): MutationScope | null {
  return accepting && epoch ? `${credential}:${epoch}` : null;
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
      Object.fromEntries(
        Array.from(entries.current, ([id, entry]) => [
          id,
          { status: entry.status, canRetry: entry.status === "outcome-unknown" && !!entry.replay },
        ]),
      ),
    );
  }, []);

  const forget = useCallback(
    (operationId: string) => {
      const entry = entries.current.get(operationId);
      if (!entry || entry.status === "pending") return;
      clearTimeout(entry.expiry);
      entries.current.delete(operationId);
      publish();
    },
    [publish],
  );

  const invalidateReplay = useCallback(() => {
    for (const entry of entries.current.values()) entry.replay = undefined;
    if (entries.current.size) publish();
  }, [publish]);

  useLayoutEffect(() => {
    mounted.current = true;
    const active = entries.current;
    return () => {
      mounted.current = false;
      for (const entry of active.values()) clearTimeout(entry.expiry);
      active.clear();
    };
  }, []);

  const dispatch = useCallback(
    async (
      operationId: string,
      entry: Tracked,
      authority: Authority,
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
          current.credential === authority.credential &&
          (!authority.epoch || current.epoch === authority.epoch)
        );
      };
      entry.status = "pending";
      publish();

      let receipt: MutationResponse;
      try {
        receipt = await execute(
          operationId,
          options.replay || options.scope ? (authority.epoch ?? undefined) : undefined,
        );
        if (!isCommittedEvent(receipt?.event) || receipt.event.operation_id !== operationId) {
          throw new NetworkError(UNCONFIRMED_SAVE, false);
        }
      } catch (error) {
        const lostAuthority =
          error instanceof ApiError &&
          (error.status === 401 ||
            error.status === 403 ||
            error.code === "event_reset_required" ||
            error.code === "restart_required");
        const sameOwner = stillCurrent();
        const ambiguous =
          isOutcomeUnknown(error) || (error instanceof NetworkError && error.aborted);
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
          entry.status = "outcome-unknown";
          const remaining = timeRemaining(entry);
          if (remaining > 0) entry.expiry = setTimeout(() => forget(operationId), remaining);
          else entries.current.delete(operationId);
          publish();
        }
        if (sameOwner) options.onOutcomeUnknown?.(operationId);
        return unknown;
      }

      const sameOwner = stillCurrent();
      if (entries.current.get(operationId) === entry) {
        entries.current.delete(operationId);
        publish();
      }
      if (!sameOwner) return unknown;
      options.onConfirmed?.(receipt);
      return { status: "confirmed", operationId, receipt };
    },
    [forget, getAuthority, publish],
  );

  const run = useCallback(
    (execute: ExecuteMutation, options: Options = {}): Promise<MutationOutcome> => {
      const operationId = generateOperationId();
      const authority = getAuthority();
      const scope = scopeOf(authority);
      if (!authority.accepting || (options.scope !== undefined && options.scope !== scope)) {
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
      const entry: Tracked = {
        status: "pending",
        started: performance.now(),
        wallStart: Date.now(),
        replay:
          options.replay && scope
            ? { authority, execute, onConfirmed: options.onConfirmed }
            : undefined,
      };
      entries.current.set(operationId, entry);
      return dispatch(operationId, entry, authority, execute, options);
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
      const replay = entry?.replay;
      if (!entry || entry.status !== "outcome-unknown" || !replay) return unknown;
      if (!timeRemaining(entry) || scopeOf(replay.authority) !== scopeOf(getAuthority())) {
        forget(operationId);
        return unknown;
      }
      clearTimeout(entry.expiry);
      return dispatch(
        operationId,
        entry,
        replay.authority,
        replay.execute,
        {
          replay: true,
          onConfirmed: replay.onConfirmed,
          onOutcomeUnknown,
        },
        true,
      );
    },
    [dispatch, forget, getAuthority],
  );

  const getScope = useCallback(() => scopeOf(getAuthority()), [getAuthority]);
  return { operations, run, retry, forget, invalidateReplay, getScope };
}
