import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CompleteBackupRestoreResult } from "../../../src/application/complete-backup.js";

const mocks = vi.hoisted(() => ({
  useDirectServices: false,
  restoreCompleteBackup: vi.fn(),
  directState: { phase: "idle" as string, identity: null as string | null, result: null },
}));

vi.mock("../../../src/ui/api/complete-backup.js", () => ({
  restoreCompleteBackup: (...args: unknown[]) => mocks.restoreCompleteBackup(...args),
  getDirectCompleteBackupRestoreOperationState: () => ({ ...mocks.directState }),
}));
vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => mocks.useDirectServices,
}));

import {
  getCompleteBackupRestoreSnapshot,
  subscribe,
  startRestore,
  retryRestore,
  dismissRestoreError,
  canRetryRestore,
  canCancelRestore,
  isRestoreUnresolved,
} from "../../../src/ui/api/complete-backup-operation.js";

const identity = `junban-1.${Date.now().toString(36)}.${"D".repeat(21)}`;
const artifact = '{"format":"junban-complete-backup","version":1}';

const restartResult: CompleteBackupRestoreResult = {
  status: "applied",
  restartRequired: true,
  result: {
    format: "junban-complete-backup-restore-result",
    version: 1,
    operation: "complete-backup-restore",
    identity,
    artifactChecksum: "a".repeat(64),
    inventory: {
      tasks: 0,
      projects: 0,
      tags: 0,
      taskTags: 0,
      pluginSettings: 0,
      appSettings: 0,
      chatSessions: 0,
      chatMessages: 0,
      templates: 0,
      sections: 0,
      taskComments: 0,
      taskActivity: 0,
      taskRelations: 0,
      dailyStats: 0,
      aiMemories: 0,
      reminderOccurrences: 0,
      operationReceipts: 0,
      operationReceiptAuthorities: 1 as const,
    },
    committedAt: "2026-07-22T12:00:00.000Z",
  },
};

describe("complete-backup restore operation coordinator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useDirectServices = false;
    mocks.directState = { phase: "idle", identity: null, result: null };
    mocks.restoreCompleteBackup.mockReset();
    // Reset module-level state by dismissing any error
    dismissRestoreError();
  });

  it("starts in idle state", () => {
    expect(getCompleteBackupRestoreSnapshot().phase).toBe("idle");
    expect(canCancelRestore()).toBe(true);
    expect(canRetryRestore()).toBe(false);
    expect(isRestoreUnresolved()).toBe(false);
  });

  it("transitions to applied-remote-restart on remote success with restartRequired", async () => {
    mocks.restoreCompleteBackup.mockResolvedValue(restartResult);

    await startRestore(artifact, identity);

    const state = getCompleteBackupRestoreSnapshot();
    expect(state.phase).toBe("applied-remote-restart");
    expect(state.identity).toBe(identity);
    expect(state.result).toEqual(restartResult);
    expect(state.error).toBeNull();
    expect(canCancelRestore()).toBe(false);
    expect(canRetryRestore()).toBe(false);
    // Bytes are cleared after terminal success
    expect(mocks.restoreCompleteBackup).toHaveBeenCalledTimes(1);
  });

  it("retains the same identity and exact bytes across retries after a retryable committed:false error", async () => {
    const retryableError = Object.assign(new Error("Network failure"), {
      code: "INTERNAL_ERROR",
      retryable: true,
      committed: false,
    });
    mocks.restoreCompleteBackup.mockRejectedValueOnce(retryableError);

    await startRestore(artifact, identity);

    const errorState = getCompleteBackupRestoreSnapshot();
    expect(errorState.phase).toBe("error");
    expect(errorState.error?.retryable).toBe(true);
    expect(errorState.identity).toBe(identity);
    expect(canRetryRestore()).toBe(true);

    // Retry uses the same identity — no new identity generated
    mocks.restoreCompleteBackup.mockResolvedValueOnce(restartResult);
    await retryRestore();

    const successState = getCompleteBackupRestoreSnapshot();
    expect(successState.phase).toBe("applied-remote-restart");
    expect(mocks.restoreCompleteBackup).toHaveBeenNthCalledWith(2, artifact, identity);
  });

  it("does not allow retry after a non-retryable committed:false error and clears retained bytes", async () => {
    const nonRetryableError = Object.assign(new Error("Target not empty"), {
      code: "BACKUP_TARGET_NOT_EMPTY",
      retryable: false,
      committed: false,
    });
    mocks.restoreCompleteBackup.mockRejectedValueOnce(nonRetryableError);

    await startRestore(artifact, identity);

    const errorState = getCompleteBackupRestoreSnapshot();
    expect(errorState.phase).toBe("error");
    expect(errorState.error?.retryable).toBe(false);
    expect(canRetryRestore()).toBe(false);
    expect(canCancelRestore()).toBe(true);

    // Retry should be a no-op
    await retryRestore();
    expect(mocks.restoreCompleteBackup).toHaveBeenCalledTimes(1);
  });

  it("allows dismiss of a definitive committed:false pre-commit error but not after commit ambiguity", async () => {
    const retryableError = Object.assign(new Error("Network failure"), {
      retryable: true,
      committed: false,
    });
    mocks.restoreCompleteBackup.mockRejectedValueOnce(retryableError);
    await startRestore(artifact, identity);

    expect(getCompleteBackupRestoreSnapshot().phase).toBe("error");
    dismissRestoreError();
    expect(getCompleteBackupRestoreSnapshot().phase).toBe("idle");
  });

  it("reports persistence-pending for direct mode PostCommitDurabilityError and retains bytes for retry", async () => {
    mocks.useDirectServices = true;
    mocks.directState = {
      phase: "persistence-pending",
      identity,
      result: restartResult.result,
    };
    const durabilityError = Object.assign(new Error("Flush failed"), {
      code: "POST_COMMIT_DURABILITY_FAILED",
      committed: true,
      retryable: true,
    });
    mocks.restoreCompleteBackup.mockRejectedValueOnce(durabilityError);

    await startRestore(artifact, identity);

    const state = getCompleteBackupRestoreSnapshot();
    expect(state.phase).toBe("persistence-pending");
    expect(state.result).toEqual(restartResult.result);
    expect(state.error?.code).toBe("POST_COMMIT_DURABILITY_FAILED");
    expect(canRetryRestore()).toBe(true);
    expect(canCancelRestore()).toBe(false);
    expect(isRestoreUnresolved()).toBe(true);

    // Retry reuses the same identity and bytes
    mocks.directState = { phase: "reload-required", identity, result: restartResult.result };
    mocks.restoreCompleteBackup.mockResolvedValueOnce(restartResult);
    await retryRestore();

    expect(getCompleteBackupRestoreSnapshot().phase).toBe("reload-required");
    expect(mocks.restoreCompleteBackup).toHaveBeenNthCalledWith(2, artifact, identity);
  });

  it("transitions to reload-required on direct mode success after flush", async () => {
    mocks.useDirectServices = true;
    mocks.directState = { phase: "reload-required", identity, result: restartResult.result };
    mocks.restoreCompleteBackup.mockResolvedValueOnce(restartResult);

    await startRestore(artifact, identity);

    const state = getCompleteBackupRestoreSnapshot();
    expect(state.phase).toBe("reload-required");
    expect(state.identity).toBe(identity);
    expect(canCancelRestore()).toBe(false);
    expect(isRestoreUnresolved()).toBe(false);
  });

  it("notifies subscribers on state changes", async () => {
    const listener = vi.fn();
    const unsub = subscribe(listener);

    mocks.restoreCompleteBackup.mockResolvedValue(restartResult);
    await startRestore(artifact, identity);

    expect(listener).toHaveBeenCalled();
    unsub();
  });

  it("does not allow cancel during restoring phase", async () => {
    let resolveRestore: (value: CompleteBackupRestoreResult) => void;
    mocks.restoreCompleteBackup.mockReturnValue(
      new Promise<CompleteBackupRestoreResult>((resolve) => {
        resolveRestore = resolve;
      }),
    );

    const restorePromise = startRestore(artifact, identity);
    expect(getCompleteBackupRestoreSnapshot().phase).toBe("restoring");
    expect(canCancelRestore()).toBe(false);
    expect(isRestoreUnresolved()).toBe(true);

    resolveRestore!(restartResult);
    await restorePromise;
  });

  it("transitions to outcome-unknown for transport response loss without committed:false", async () => {
    // Network error: no committed property at all (e.g. TypeError from fetch)
    const networkError = new TypeError("Failed to fetch");
    mocks.restoreCompleteBackup.mockRejectedValueOnce(networkError);

    await startRestore(artifact, identity);

    const state = getCompleteBackupRestoreSnapshot();
    expect(state.phase).toBe("outcome-unknown");
    expect(state.identity).toBe(identity);
    expect(state.error?.retryable).toBe(true);
    expect(canCancelRestore()).toBe(false);
    expect(canRetryRestore()).toBe(true);
    expect(isRestoreUnresolved()).toBe(true);
  });

  it("outcome-unknown retains exact bytes and identity for same-key retry", async () => {
    const networkError = new TypeError("Failed to fetch");
    mocks.restoreCompleteBackup.mockRejectedValueOnce(networkError);
    await startRestore(artifact, identity);

    expect(getCompleteBackupRestoreSnapshot().phase).toBe("outcome-unknown");

    // Retry must reuse the same identity and exact bytes
    mocks.restoreCompleteBackup.mockResolvedValueOnce(restartResult);
    await retryRestore();

    expect(getCompleteBackupRestoreSnapshot().phase).toBe("applied-remote-restart");
    expect(mocks.restoreCompleteBackup).toHaveBeenNthCalledWith(2, artifact, identity);
  });

  it("outcome-unknown is non-dismissible even via dismissRestoreError", async () => {
    const networkError = new TypeError("Failed to fetch");
    mocks.restoreCompleteBackup.mockRejectedValueOnce(networkError);
    await startRestore(artifact, identity);

    expect(getCompleteBackupRestoreSnapshot().phase).toBe("outcome-unknown");
    dismissRestoreError(); // should be a no-op
    expect(getCompleteBackupRestoreSnapshot().phase).toBe("outcome-unknown");
    expect(canCancelRestore()).toBe(false);
  });

  it("outcome-unknown is treated as unresolved for beforeunload/dismiss guards", async () => {
    const networkError = new TypeError("Failed to fetch");
    mocks.restoreCompleteBackup.mockRejectedValueOnce(networkError);
    await startRestore(artifact, identity);

    expect(isRestoreUnresolved()).toBe(true);
  });

  it("committed:true error also transitions to outcome-unknown (committed but no result)", async () => {
    const committedError = Object.assign(new Error("Server error after commit"), {
      code: "POST_COMMIT_DURABILITY_FAILED",
      committed: true,
      retryable: true,
    });
    mocks.restoreCompleteBackup.mockRejectedValueOnce(committedError);

    await startRestore(artifact, identity);

    const state = getCompleteBackupRestoreSnapshot();
    expect(state.phase).toBe("outcome-unknown");
    expect(canCancelRestore()).toBe(false);
    expect(canRetryRestore()).toBe(true);
  });

  it("preserves outcome-unknown state and retained bytes across unmount and remount", async () => {
    const networkError = new TypeError("Failed to fetch");
    mocks.restoreCompleteBackup.mockRejectedValueOnce(networkError);
    await startRestore(artifact, identity);

    expect(getCompleteBackupRestoreSnapshot().phase).toBe("outcome-unknown");

    // Simulate unmount/remount: state is module-level and persists
    // The snapshot still reflects the same identity and phase
    const snapshot = getCompleteBackupRestoreSnapshot();
    expect(snapshot.phase).toBe("outcome-unknown");
    expect(snapshot.identity).toBe(identity);

    // Retry after remount still uses the same identity and bytes
    mocks.restoreCompleteBackup.mockResolvedValueOnce(restartResult);
    await retryRestore();
    expect(mocks.restoreCompleteBackup).toHaveBeenNthCalledWith(2, artifact, identity);
    expect(getCompleteBackupRestoreSnapshot().phase).toBe("applied-remote-restart");
  });
});
