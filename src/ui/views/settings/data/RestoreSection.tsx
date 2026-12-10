import { useCallback, useRef, useState } from "react";
import { restoreAutomaticBackup, restoreBackup } from "../../../api/client";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { useWorkspace } from "../../../context/WorkspaceContext";
import { formatRelativeDate } from "../../../lib/dates";
import { SettingsStatusBanner } from "../settingsComponents";
import { secondaryButtonClass } from "../settingsHelpers";
import { describeRestoreError, unconfirmedRestore } from "./describeRestoreError";
import type { BackupMessage, DataSectionProps } from "./shared";
import type { AutomaticBackups } from "./useAutomaticBackups";

/** A chosen file, or the day of a kept automatic backup. */
type RestoreChoice = { file: File } | { date: string };

/** "Yesterday" reads as "yesterday" inside a sentence; dates like "Aug 1" stay as they are. */
function inSentence(day: string): string {
  return /^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day;
}

function describeChoice(choice: RestoreChoice | null): string {
  if (!choice) return "";
  return "file" in choice
    ? `the ones in “${choice.file.name}”`
    : `the automatic backup from ${inSentence(formatRelativeDate(choice.date))}`;
}

export function RestoreSection({
  busy,
  setBusy,
  disabled,
  automatic,
}: DataSectionProps & { automatic: AutomaticBackups }) {
  const { restartReason, enterRestartRequired } = useWorkspace();
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const restoreButtonRef = useRef<HTMLButtonElement>(null);
  const [choice, setChoice] = useState<RestoreChoice | null>(null);
  const [restoreMessage, setRestoreMessage] = useState<BackupMessage | null>(null);
  const restoreBusy = busy === "restore";
  // A copy made before an upgrade can't be restored, so it isn't offered.
  const automaticBackups = automatic.status?.backups.filter((backup) => backup.restorable) ?? [];

  const stageRestoreFile = useCallback((file: File | null) => {
    if (!file) return;
    // The native chooser may leave focus on the document rather than the opener.
    restoreButtonRef.current?.focus();
    setChoice({ file });
    setRestoreMessage(null);
  }, []);

  const cancelRestore = useCallback(() => {
    if (restoreBusy) return;
    setRestoreMessage({ kind: "warning", text: "Restore cancelled. Your tasks haven’t changed." });
    setChoice(null);
  }, [restoreBusy]);

  const confirmRestore = async () => {
    if (!choice || disabled) return;
    setBusy("restore");
    setRestoreMessage(null);
    try {
      const result =
        "file" in choice
          ? await restoreBackup(choice.file)
          : await restoreAutomaticBackup(choice.date);
      if (result?.restart_required !== true) throw new Error(unconfirmedRestore);
      enterRestartRequired("Restore complete. Restart Junban to continue.", true);
    } catch (error) {
      const notice = await describeRestoreError(error);
      if (notice.restart) enterRestartRequired(notice.text);
      else setRestoreMessage(notice);
    } finally {
      setChoice(null);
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
        {automaticBackups.length > 0 && (
          <details className="max-w-lg text-sm text-on-surface-muted">
            <summary className="w-fit cursor-pointer rounded-sm text-on-surface-secondary focus-visible:ring-2 focus-visible:ring-focus">
              Restore an automatic backup
            </summary>
            <ul className="mt-2 divide-y divide-border">
              {automaticBackups.map((backup) => {
                const day = formatRelativeDate(backup.date);
                return (
                  <li key={backup.date} className="flex items-center justify-between gap-4 py-2">
                    <span className="text-on-surface">{day}</span>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`Restore the automatic backup from ${day}`}
                      onClick={() => {
                        setChoice({ date: backup.date });
                        setRestoreMessage(null);
                      }}
                      className={`min-h-11 ${secondaryButtonClass(disabled)}`}
                    >
                      Restore…
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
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
          open={choice !== null && !restartReason}
          title="Restore a backup?"
          message={`Replace your tasks and settings with ${describeChoice(choice)}? Changes you’ve made since then will be lost, and Junban will need to restart.`}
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
