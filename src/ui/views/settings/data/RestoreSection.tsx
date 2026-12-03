import { useCallback, useRef, useState } from "react";
import { restoreBackup } from "../../../api/client";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { SettingsStatusBanner } from "../settingsComponents";
import { secondaryButtonClass } from "../settingsHelpers";
import { describeRestoreError, unconfirmedRestore } from "./describeRestoreError";
import type { BackupMessage, DataSectionProps } from "./shared";

export function RestoreSection({ busy, setBusy, disabled }: DataSectionProps) {
  const { restartReason, enterRestartRequired } = useWorkspace();
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const restoreButtonRef = useRef<HTMLButtonElement>(null);
  const [stagedRestoreFile, setStagedRestoreFile] = useState<File | null>(null);
  const [restoreMessage, setRestoreMessage] = useState<BackupMessage | null>(null);
  const restoreBusy = busy === "restore";

  const stageRestoreFile = useCallback((file: File | null) => {
    if (!file) return;
    // The native chooser may leave focus on the document rather than the opener.
    restoreButtonRef.current?.focus();
    setStagedRestoreFile(file);
    setRestoreMessage(null);
  }, []);

  const cancelRestore = useCallback(() => {
    if (restoreBusy) return;
    setRestoreMessage({ kind: "warning", text: "Restore cancelled. Your tasks haven’t changed." });
    setStagedRestoreFile(null);
  }, [restoreBusy]);

  const confirmRestore = async () => {
    if (!stagedRestoreFile || disabled) return;
    setBusy("restore");
    setRestoreMessage(null);
    try {
      const result = await restoreBackup(stagedRestoreFile);
      if (result?.restart_required !== true) throw new Error(unconfirmedRestore);
      enterRestartRequired("Restore complete. Restart Junban to continue.", true);
    } catch (error) {
      const notice = await describeRestoreError(error);
      if (notice.restart) enterRestartRequired(notice.text);
      else setRestoreMessage(notice);
    } finally {
      setStagedRestoreFile(null);
      setBusy(null);
    }
  };

  return (
    <>
      <section className="space-y-4">
        <h3 className="text-base font-semibold text-on-surface">Restore</h3>
        <p className="max-w-lg text-sm text-on-surface-muted">
          Restoring replaces your current tasks and settings. You’ll need to restart Junban.
        </p>
        <button
          ref={restoreButtonRef}
          type="button"
          disabled={disabled}
          onClick={() => restoreInputRef.current?.click()}
          className={`min-h-11 max-sm:w-full ${secondaryButtonClass(disabled)}`}
        >
          Restore a backup…
        </button>
        <input
          ref={restoreInputRef}
          type="file"
          aria-label="Backup file to restore"
          accept=".junban-backup"
          hidden
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0] ?? null;
            input.value = "";
            if (!disabled) stageRestoreFile(file);
          }}
        />
        {restoreMessage && (
          <SettingsStatusBanner kind={restoreMessage.kind}>
            {restoreMessage.text}
          </SettingsStatusBanner>
        )}
        {restartReason && (
          <SettingsStatusBanner kind="warning">
            <p>{restartReason}</p>
            <p className="mt-2">
              Stop and start Junban on the computer running it, then reconnect.
            </p>
          </SettingsStatusBanner>
        )}
      </section>

      <div className="[overflow-wrap:anywhere]">
        <ConfirmDialog
          open={stagedRestoreFile !== null && !restartReason}
          title="Restore a backup?"
          message={`Replace your tasks and settings with the ones in “${stagedRestoreFile?.name ?? ""}”? Junban will need to restart.`}
          confirmLabel={restoreBusy ? "Restoring…" : "Replace tasks and settings"}
          cancelLabel="Cancel"
          danger
          pending={restoreBusy}
          onConfirm={() => void confirmRestore()}
          onCancel={cancelRestore}
        />
      </div>
    </>
  );
}
