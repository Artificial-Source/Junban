import { useId, useRef, useState } from "react";
import { ApiError, createBackup, validateBackup } from "../../../api/client";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { isDesktop } from "../../../desktop/bridge";
import { downloadDesktopArtifact } from "../../../desktop/download";
import { SettingRow, SettingsStatusBanner, SettingsToggle } from "../settingsComponents";
import { downloadBlob, primaryButtonClass, secondaryButtonClass } from "../settingsHelpers";
import { stagedOperationBusy, type BackupMessage, type DataSectionProps } from "./shared";
import { lastAutomaticBackup, type AutomaticBackups } from "./useAutomaticBackups";

const AUTOMATIC_LABEL = "Back up automatically every day";

function AutomaticBackupRow({
  automatic,
  disabled,
  native,
}: {
  automatic: AutomaticBackups;
  disabled: boolean;
  native: boolean;
}) {
  const { status } = automatic;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const where = native ? "on this computer" : "on the computer running Junban";
  const keeps = `Keeps the last 7 backups, one for each day Junban runs, ${where}.`;
  const kept = status?.backups.length ?? 0;
  const description = automatic.loadFailed
    ? "Couldn’t check automatic backups."
    : !status
      ? keeps
      : status.enabled
        ? `${keeps} ${lastAutomaticBackup(status)}`
        : kept > 0
          ? `Off. The backups already kept stay ${where} until you delete them.`
          : `Off. Turn on to keep the last 7 backups, one for each day Junban runs, ${where}.`;
  return (
    <div className="max-w-lg space-y-2">
      <SettingRow label={AUTOMATIC_LABEL} description={description}>
        <SettingsToggle
          enabled={status?.enabled ?? false}
          disabled={disabled || automatic.saving || !status}
          onToggle={() => status && automatic.setEnabled(!status.enabled)}
          label={AUTOMATIC_LABEL}
        />
      </SettingRow>
      {kept > 0 && (
        <button
          type="button"
          disabled={disabled || automatic.saving}
          onClick={() => setConfirmingDelete(true)}
          className={`min-h-11 max-sm:w-full ${secondaryButtonClass(disabled || automatic.saving)}`}
        >
          Delete automatic backups…
        </button>
      )}
      {automatic.saveFailed && (
        <SettingsStatusBanner kind="error">
          Couldn’t change automatic backups. Try again.
        </SettingsStatusBanner>
      )}
      {status?.enabled && status.last_failure_at && (
        <SettingsStatusBanner kind="warning">
          The last automatic backup didn’t finish. Junban will try again later.
        </SettingsStatusBanner>
      )}
      <ConfirmDialog
        open={confirmingDelete}
        title="Delete automatic backups?"
        message={`Delete the ${kept} automatic ${kept === 1 ? "backup" : "backups"} kept ${where}? Your tasks aren’t affected, and backups you downloaded stay where you saved them.${status?.enabled ? " Junban will wait until tomorrow to make another automatic backup." : ""}`}
        confirmLabel="Delete backups"
        cancelLabel="Cancel"
        danger
        onConfirm={() => {
          setConfirmingDelete(false);
          automatic.deleteAll();
        }}
        onCancel={() => setConfirmingDelete(false)}
      />
    </div>
  );
}

function backupCheckError(error: unknown): BackupMessage {
  if (error instanceof ApiError) {
    if (error.code === "staged_artifact_conflict") {
      return { kind: "warning", text: stagedOperationBusy };
    }
    if (error.status === 413 || error.status === 422) {
      const cause =
        error.status === 413 ? "The file is too large." : "The file is invalid or unsupported.";
      return {
        kind: "error",
        text: `This version of Junban can’t restore this file. Your tasks haven’t changed. ${cause}`,
        chooseAnother: true,
      };
    }
    if (error.status === 401 || error.status === 403) {
      return { kind: "error", text: "This connection can’t check backups." };
    }
  }
  return { kind: "error", text: "Couldn’t finish checking. Try again." };
}

export function BackupSection({
  busy,
  setBusy,
  disabled,
  automatic,
}: DataSectionProps & { automatic: AutomaticBackups }) {
  const native = isDesktop();
  const checkInputRef = useRef<HTMLInputElement>(null);
  const checkHelpId = useId();
  const [checkingName, setCheckingName] = useState<string | null>(null);
  const [backupMessage, setBackupMessage] = useState<BackupMessage | null>(null);
  const backupBusy = busy === "backup";

  const handleBackup = async () => {
    setBusy("backup");
    setBackupMessage(null);
    try {
      if (native) {
        const saved = await downloadDesktopArtifact("junban.junban-backup", createBackup);
        setBackupMessage({ kind: "success", text: `Saved to Downloads: ${saved}` });
        return;
      }
      const artifact = await createBackup();
      downloadBlob(artifact);
      setBackupMessage({
        kind: "success",
        text: `Download started: ${artifact.filename}. Find it in your browser’s downloads.`,
      });
    } catch (error) {
      if (native && error instanceof Error && error.message === "Download was cancelled") {
        setBackupMessage({ kind: "warning", text: "Download cancelled." });
      } else {
        setBackupMessage({
          kind: "error",
          text:
            error instanceof ApiError && error.code === "staged_artifact_conflict"
              ? stagedOperationBusy
              : "Couldn’t create the backup. Try again.",
        });
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCheck = async (file: File) => {
    setBusy("check");
    setCheckingName(file.name);
    setBackupMessage(null);
    try {
      await validateBackup(file);
      setBackupMessage({
        kind: "success",
        text: `Backup checked. You can restore from “${file.name}” with this version of Junban. Your tasks haven’t changed.`,
      });
    } catch (error) {
      setBackupMessage(backupCheckError(error));
    } finally {
      setCheckingName(null);
      setBusy(null);
    }
  };

  return (
    <section className="space-y-4">
      <h3 className="text-base font-semibold text-on-surface">Backup</h3>
      <p className="max-w-lg text-sm text-on-surface-muted">
        Back up your tasks and settings. Use Export if you just want a copy of your tasks.
      </p>
      <details className="max-w-lg text-sm text-on-surface-muted">
        <summary className="w-fit cursor-pointer rounded-sm text-on-surface-secondary focus-visible:ring-2 focus-visible:ring-focus">
          What’s included?
        </summary>
        <p className="mt-2">
          Your tasks, settings and plugin data are included. Passwords and access keys, diagnostic
          logs and plugin files are not. Keep your backup private and your plugin files separately.
          After a restore, check your plugins before turning them on again.
        </p>
      </details>
      <AutomaticBackupRow automatic={automatic} disabled={disabled} native={native} />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-desktop-download={native || undefined}
          disabled={disabled}
          aria-busy={backupBusy}
          onClick={() => void handleBackup()}
          className={`min-h-11 max-sm:w-full ${primaryButtonClass(disabled)}`}
        >
          {backupBusy ? "Creating backup…" : "Create backup"}
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-busy={checkingName !== null}
          aria-describedby={checkHelpId}
          onClick={() => checkInputRef.current?.click()}
          className={`min-h-11 max-sm:w-full ${secondaryButtonClass(disabled)}`}
        >
          Check a backup…
        </button>
        <input
          ref={checkInputRef}
          type="file"
          aria-label="Backup file to check"
          accept=".junban-backup"
          hidden
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            input.value = "";
            if (file && !disabled) void handleCheck(file);
          }}
        />
      </div>
      <p id={checkHelpId} className="max-w-lg text-sm text-on-surface-muted">
        Junban reads this file to test it. Your tasks don’t change.
        {!native && " The file is checked on the computer running Junban."}
      </p>
      {checkingName !== null ? (
        <SettingsStatusBanner kind="info">
          <span className="[overflow-wrap:anywhere]">Checking {checkingName}…</span>
        </SettingsStatusBanner>
      ) : (
        backupMessage && (
          <SettingsStatusBanner kind={backupMessage.kind}>
            <p className="[overflow-wrap:anywhere]">{backupMessage.text}</p>
            {backupMessage.chooseAnother && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => checkInputRef.current?.click()}
                className={`mt-2 min-h-11 ${secondaryButtonClass(disabled)}`}
              >
                Choose another file
              </button>
            )}
          </SettingsStatusBanner>
        )
      )}
    </section>
  );
}
