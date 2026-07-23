import { useSyncExternalStore } from "react";
import type { CompleteBackupRestoreResult } from "../../application/complete-backup.js";
import { requestPackagedDesktopRestartAfterRestore } from "../desktop-runtime-config.js";
import {
  restoreCompleteBackup,
  getDirectCompleteBackupRestoreOperationState,
} from "./complete-backup.js";
import { useDirectServices } from "./helpers.js";

/**
 * Unified operation phase for complete-backup restore across direct (sql.js)
 * and remote (Hono/Vite) transports. The coordinator retains the exact
 * artifact bytes and identity at module scope so an unresolved restore
 * survives DataTab/Settings unmount and supports bounded retry.
 */
export type CompleteBackupRestorePhase =
  | "idle"
  | "restoring"
  | "error"
  | "outcome-unknown"
  | "persistence-pending"
  | "applied-remote-restart"
  | "reload-required";

export interface CompleteBackupRestoreError {
  message: string;
  code?: string;
  retryable: boolean;
  committed?: boolean;
}

export interface CompleteBackupRestoreOperationState {
  phase: CompleteBackupRestorePhase;
  identity: string | null;
  result: CompleteBackupRestoreResult | null;
  error: CompleteBackupRestoreError | null;
}

type Listener = () => void;

const DEFAULT_STATE: CompleteBackupRestoreOperationState = {
  phase: "idle",
  identity: null,
  result: null,
  error: null,
};

let currentState: CompleteBackupRestoreOperationState = DEFAULT_STATE;
/** Retained artifact bytes for retry. Cleared on success, non-retryable
 *  error, cancel-before-dispatch, or new file selection. */
let retainedArtifact: Uint8Array | null = null;
const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(next: CompleteBackupRestoreOperationState): void {
  currentState = next;
  notify();
}

/** Subscribe to operation state changes. Safe to call from any component. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Current operation snapshot (stable reference until next state change). */
export function getCompleteBackupRestoreSnapshot(): CompleteBackupRestoreOperationState {
  return currentState;
}

/** React hook for subscribing to operation state in a component. */
export function useCompleteBackupRestoreState(): CompleteBackupRestoreOperationState {
  return useSyncExternalStore(
    subscribe,
    getCompleteBackupRestoreSnapshot,
    getCompleteBackupRestoreSnapshot,
  );
}

/** Whether the restore is in flight, outcome-unknown, or committed-but-pending (ambiguous). */
export function isRestoreUnresolved(): boolean {
  const phase = currentState.phase;
  return phase === "restoring" || phase === "outcome-unknown" || phase === "persistence-pending";
}

/** Whether a retry is available for the current state. */
export function canRetryRestore(): boolean {
  if (currentState.phase === "error" && currentState.error?.retryable === true) return true;
  if (currentState.phase === "outcome-unknown") return true;
  if (currentState.phase === "persistence-pending") return true;
  return false;
}

/**
 * Whether cancel/dismiss is allowed. Only definitive pre-commit rejections
 * (committed:false) and idle state are dismissible. Unknown outcomes,
 * persistence-pending, committed, and terminal states are never dismissible.
 */
export function canCancelRestore(): boolean {
  return currentState.phase === "idle" || currentState.phase === "error";
}

/**
 * Dismiss a pre-commit error. Clears retained bytes and identity. Not allowed
 * after dispatch/commit ambiguity (persistence-pending, applied-remote-restart,
 * reload-required).
 */
export function dismissRestoreError(): void {
  if (!canCancelRestore()) return;
  retainedArtifact = null;
  setState(DEFAULT_STATE);
}

/** Force-reset all operation state. Intended for test cleanup. */
export function resetCompleteBackupRestoreForTests(): void {
  retainedArtifact = null;
  setState(DEFAULT_STATE);
}

/**
 * Begin a new restore with the given artifact bytes and identity. The identity
 * and exact bytes are retained across retries. Rejects if a restore is
 * unresolved or in a terminal committed state — a new file is selectable only
 * from idle or definitively dismissed pre-commit error state.
 *
 * The caller's Uint8Array is cloned once so later caller mutation cannot
 * change the retained bytes used for every retry.
 */
export function startRestore(artifact: Uint8Array, identity: string): Promise<void> {
  if (currentState.phase !== "idle" && currentState.phase !== "error") {
    return Promise.resolve();
  }
  retainedArtifact = new Uint8Array(artifact);
  setState({ phase: "restoring", identity, result: null, error: null });
  return executeRestore();
}

/** Retry the current restore with the same identity and exact bytes. */
export function retryRestore(): Promise<void> {
  if (!canRetryRestore()) return Promise.resolve();
  if (!retainedArtifact || !currentState.identity) return Promise.resolve();
  setState({
    phase: "restoring",
    identity: currentState.identity,
    result: null,
    error: null,
  });
  return executeRestore();
}

function extractErrorMetadata(error: unknown): CompleteBackupRestoreError {
  const message = error instanceof Error ? error.message : String(error);
  const obj =
    error !== null && typeof error === "object" ? (error as Record<string, unknown>) : null;
  const code = obj && typeof obj.code === "string" ? obj.code : undefined;
  const retryable = obj && typeof obj.retryable === "boolean" ? obj.retryable : false;
  const committed = obj && typeof obj.committed === "boolean" ? obj.committed : undefined;
  return {
    message,
    ...(code ? { code } : {}),
    retryable,
    ...(committed !== undefined ? { committed } : {}),
  };
}

async function executeRestore(): Promise<void> {
  if (!retainedArtifact || !currentState.identity) return;
  const artifact = retainedArtifact;
  const identity = currentState.identity;
  const direct = useDirectServices();

  try {
    const result = await restoreCompleteBackup(artifact, identity);

    if (direct) {
      const directState = getDirectCompleteBackupRestoreOperationState();
      if (directState.phase === "reload-required") {
        retainedArtifact = null;
        setState({ phase: "reload-required", identity, result, error: null });
      } else if (directState.phase === "persistence-pending") {
        setState({
          phase: "persistence-pending",
          identity,
          result: directState.result,
          error: null,
        });
      } else {
        retainedArtifact = null;
        setState(DEFAULT_STATE);
      }
    } else {
      if (result.restartRequired) {
        retainedArtifact = null;
        setState({ phase: "applied-remote-restart", identity, result, error: null });
        try {
          await requestPackagedDesktopRestartAfterRestore();
        } catch {
          // The restore is confirmed applied and the server restart barrier is
          // active. Keep the explicit restart state rather than domain-retrying.
        }
      } else {
        retainedArtifact = null;
        setState(DEFAULT_STATE);
      }
    }
  } catch (error) {
    const directState = direct ? getDirectCompleteBackupRestoreOperationState() : null;

    if (directState?.phase === "persistence-pending") {
      // PostCommitDurabilityError — committed but flush failed. Retain bytes
      // for retry; do not allow cancel.
      setState({
        phase: "persistence-pending",
        identity,
        result: directState.result,
        error: {
          message:
            error instanceof Error
              ? error.message
              : "Restore committed but could not be saved to disk.",
          code: "POST_COMMIT_DURABILITY_FAILED",
          retryable: true,
        },
      });
    } else {
      const metadata = extractErrorMetadata(error);
      if (metadata.committed === false) {
        // Definitive pre-commit rejection: safe to dismiss and clear bytes.
        setState({
          phase: "error",
          identity,
          result: null,
          error: metadata,
        });
        if (!metadata.retryable) {
          retainedArtifact = null;
        }
      } else {
        // Unknown outcome (transport response loss, network failure, or
        // committed:true without a result). The server may have committed.
        // Retain exact bytes+identity for same-key retry; do not allow cancel.
        setState({
          phase: "outcome-unknown",
          identity,
          result: null,
          error: {
            ...metadata,
            message:
              "The restore outcome could not be confirmed. Retry with the same backup to verify, or restart Junban.",
            retryable: true,
          },
        });
      }
    }
  }
}
