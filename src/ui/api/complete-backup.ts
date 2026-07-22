import type { CompleteBackupRestoreResult } from "../../application/complete-backup.js";
import { normalizeOperationError } from "../../application/operations.js";
import { PostCommitDurabilityError } from "../../core/errors.js";
import { BASE, apiFetch, handleResponse, useDirectServices } from "./helpers.js";
import { executeDirectMutation, getPrivilegedServices } from "./direct-services.js";

export type DirectCompleteBackupRestorePhase =
  | "idle"
  | "restoring"
  | "persistence-pending"
  | "reload-required";

export interface DirectCompleteBackupRestoreOperationState {
  phase: DirectCompleteBackupRestorePhase;
  identity: string | null;
  result: CompleteBackupRestoreResult | null;
}

let directRestoreState: DirectCompleteBackupRestoreOperationState = {
  phase: "idle",
  identity: null,
  result: null,
};

export function getDirectCompleteBackupRestoreOperationState(): DirectCompleteBackupRestoreOperationState {
  return { ...directRestoreState };
}

function setDirectRestoreState(state: DirectCompleteBackupRestoreOperationState): void {
  directRestoreState = state;
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("junban:complete-backup-restore-state", {
        detail: getDirectCompleteBackupRestoreOperationState(),
      }),
    );
  }
}

function forceRendererReload(result: CompleteBackupRestoreResult): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("junban:complete-backup-restore-committed", { detail: result }),
  );
  window.location.reload();
}

export async function exportCompleteBackup(): Promise<string> {
  if (useDirectServices()) {
    try {
      return await (await getPrivilegedServices()).completeBackupService.exportArtifact();
    } catch (error) {
      throw normalizeOperationError(error);
    }
  }
  const response = await apiFetch(`${BASE}/backup/complete`);
  if (!response.ok) return handleResponse<string>(response);
  return response.text();
}

export async function restoreCompleteBackup(
  artifact: string | Uint8Array,
  identity: string,
): Promise<CompleteBackupRestoreResult> {
  if (!useDirectServices()) {
    const response = await apiFetch(`${BASE}/backup/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Idempotency-Key": identity,
      },
      body: typeof artifact === "string" ? artifact : artifact.slice().buffer,
    });
    return handleResponse<CompleteBackupRestoreResult>(response);
  }

  const operation = async (): Promise<CompleteBackupRestoreResult> => {
    let services: Awaited<ReturnType<typeof getPrivilegedServices>>;
    try {
      services = await getPrivilegedServices();
    } catch (error) {
      throw normalizeOperationError(error);
    }
    setDirectRestoreState({ phase: "restoring", identity, result: null });
    try {
      const result = await services.completeBackupService.restoreArtifact(artifact, identity);
      if (!result.restartRequired) {
        setDirectRestoreState({ phase: "idle", identity: null, result });
        return result;
      }

      setDirectRestoreState({ phase: "persistence-pending", identity, result });
      try {
        await services.flush();
      } catch (error) {
        throw new PostCommitDurabilityError(error, services.flush, result);
      }

      setDirectRestoreState({ phase: "reload-required", identity, result });
      forceRendererReload(result);
      return result;
    } catch (error) {
      if (error instanceof PostCommitDurabilityError) {
        setDirectRestoreState({
          phase: "persistence-pending",
          identity,
          result: directRestoreState.result,
        });
        throw error;
      } else if (services.completeBackupRuntime.restartRequired) {
        setDirectRestoreState({
          phase: "reload-required",
          identity,
          result: directRestoreState.result,
        });
      } else {
        setDirectRestoreState({ phase: "idle", identity: null, result: null });
      }
      throw normalizeOperationError(error);
    }
  };

  return executeDirectMutation(operation);
}
