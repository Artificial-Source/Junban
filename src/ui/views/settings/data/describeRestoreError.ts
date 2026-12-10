import { ApiError, getHealth } from "../../../api/client";
import { stagedOperationBusy, type BackupMessage } from "./shared";

export const unconfirmedRestore =
  "Couldn’t confirm the restore. Check whether Junban needs a restart before trying again.";

/** A stopped owner doesn't tell us whether the replacement succeeded. */
export async function describeRestoreError(
  error: unknown,
): Promise<BackupMessage & { restart?: boolean }> {
  const code = error instanceof ApiError ? error.code : null;
  switch (code) {
    case "storage_busy":
      return { kind: "error", text: "Junban is busy. The backup wasn’t applied. Try again." };
    case "staged_artifact_conflict":
    case "maintenance_conflict":
      return { kind: "error", text: stagedOperationBusy };
    case "validation_error":
      return {
        kind: "error",
        text: "This version of Junban can’t restore this file. Your tasks haven’t changed.",
      };
    case "not_found":
      return {
        kind: "error",
        text: "That automatic backup is no longer kept. Your tasks haven’t changed.",
      };
    case "payload_too_large":
    case "body_too_large":
      return {
        kind: "error",
        text: "This backup is larger than Junban can read. Choose a smaller backup.",
      };
    case "authentication_required":
    case "operator_required":
    case "insufficient_scope":
      return { kind: "error", text: "This connection can’t restore backups." };
    case "invalid_body":
    case "request_body_timeout":
      return {
        kind: "error",
        text: "Couldn’t read the backup file. Your tasks haven’t changed. Try again.",
      };
    case "restore_rolled_back":
      return {
        kind: "error",
        restart: true,
        text: "Restore failed. Your original tasks and settings are back. Restart Junban before trying again.",
      };
    case "recovery_required":
      return {
        kind: "error",
        restart: true,
        text: "Restore failed. Junban needs recovery. Ask the person running Junban for help.",
      };
    case "maintenance_ai_timeout":
    case "maintenance_plugin_unavailable":
    case "maintenance_forwarder_timeout":
    case "maintenance_drain_timeout":
      return {
        kind: "error",
        restart: true,
        text: "The restore stopped before replacing your tasks. Restart Junban before trying again.",
      };
  }
  const restart =
    code === "restart_required" ||
    (await getHealth().then(
      (health) => health.restart_required,
      () => false,
    ));
  if (code === "storage_unavailable" || code === "storage_error") {
    return {
      kind: "error",
      restart,
      text: restart
        ? "Junban couldn’t finish restoring. Restart Junban and check your tasks before trying again."
        : "Couldn’t finish restoring. Check your tasks before trying again.",
    };
  }
  return {
    kind: "warning",
    restart,
    text: restart
      ? "Couldn’t confirm the restore. Restart Junban and check your tasks before trying again."
      : unconfirmedRestore,
  };
}
