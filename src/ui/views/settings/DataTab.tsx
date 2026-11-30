/**
 * Data — backup, import, export, and confirmed restore.
 */
import { useCallback, useId, useRef, useState } from "react";
import {
  ApiError,
  applyImport,
  createBackup,
  exportTasks,
  getHealth,
  previewImport,
  restoreBackup,
  validateBackup,
  type TransferFormatDto,
  type TransferPreviewResponse,
} from "../../api/client";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useWorkspace } from "../../context/WorkspaceContext";
import { desktop, isDesktop } from "../../desktop/bridge";
import { downloadDesktopArtifact } from "../../desktop/download";
import { SettingsStatusBanner } from "./settingsComponents";
import { downloadBlob, primaryButtonClass, secondaryButtonClass } from "./settingsHelpers";

const IMPORT_FORMATS: { value: TransferFormatDto; label: string }[] = [
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
  { value: "markdown", label: "Markdown" },
  { value: "todoist_json", label: "Todoist JSON" },
];

const EXPORT_FORMATS: { value: "json" | "csv" | "markdown"; label: string }[] = [
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
  { value: "markdown", label: "Markdown" },
];

type BackupMessage = {
  kind: "success" | "error" | "warning";
  text: string;
  chooseAnother?: boolean;
};

const stagedOperationBusy =
  "Another backup, restore, or export is in progress. Try again when it finishes.";
const unconfirmedRestore =
  "Couldn’t confirm the restore. Check whether Junban needs a restart before trying again.";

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

function restoreRefusal(error: ApiError): string | null {
  switch (error.code) {
    case "staged_artifact_conflict":
    case "maintenance_conflict":
      return stagedOperationBusy;
    case "validation_error":
      return "This version of Junban can’t restore this file. Your tasks haven’t changed.";
    case "payload_too_large":
    case "body_too_large":
      return "This backup is larger than Junban can read. Choose a smaller backup.";
    case "authentication_required":
    case "operator_required":
    case "insufficient_scope":
      return "This connection can’t restore backups.";
    case "invalid_body":
    case "request_body_timeout":
      return "Couldn’t read the backup file. Your tasks haven’t changed. Try again.";
    default:
      return null;
  }
}

export function DataTab() {
  const { runMutation, showToast, refreshCatalog, enterRestartRequired } = useWorkspace();
  const native = isDesktop();
  const importInputRef = useRef<HTMLInputElement>(null);
  const checkInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const restoreButtonRef = useRef<HTMLButtonElement>(null);
  const checkHelpId = useId();

  const [importFormat, setImportFormat] = useState<TransferFormatDto>("json");
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importContent, setImportContent] = useState<string | null>(null);
  const [preview, setPreview] = useState<TransferPreviewResponse | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importMessage, setImportMessage] = useState<{
    kind: "error" | "success" | "info";
    text: string;
  } | null>(null);

  const [exportFormat, setExportFormat] = useState<"json" | "csv" | "markdown">("json");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const [backupBusy, setBackupBusy] = useState(false);
  const [checkingName, setCheckingName] = useState<string | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [stagedRestoreFile, setStagedRestoreFile] = useState<File | null>(null);
  const [backupMessage, setBackupMessage] = useState<BackupMessage | null>(null);
  const [restoreMessage, setRestoreMessage] = useState<BackupMessage | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const dataDisabled =
    backupBusy || checkingName !== null || restoreBusy || exportBusy || restartRequired;

  const handleImportFile = useCallback(async (file: File | null) => {
    setPreview(null);
    setImportMessage(null);
    if (!file) {
      setImportFileName(null);
      setImportContent(null);
      return;
    }
    try {
      const text = await file.text();
      setImportFileName(file.name);
      setImportContent(text);
    } catch {
      setImportFileName(null);
      setImportContent(null);
      setImportMessage({ kind: "error", text: "Could not read the selected file." });
    }
  }, []);

  const handlePreview = useCallback(async () => {
    if (!importContent) {
      setImportMessage({ kind: "error", text: "Choose a file to import first." });
      return;
    }
    setImportBusy(true);
    setImportMessage(null);
    setPreview(null);
    try {
      const result = await previewImport({ format: importFormat, content: importContent });
      setPreview(result);
      setImportMessage({
        kind: "info",
        text: `Preview ready: ${result.drafts.length} task${result.drafts.length === 1 ? "" : "s"}${
          result.warnings.length > 0
            ? `, ${result.warnings.length} warning${result.warnings.length === 1 ? "" : "s"}`
            : ""
        }.`,
      });
    } catch (error) {
      setImportMessage({
        kind: "error",
        text: error instanceof ApiError ? error.message : "Import preview failed.",
      });
    } finally {
      setImportBusy(false);
    }
  }, [importContent, importFormat]);

  const handleApply = useCallback(async () => {
    if (!importContent || !preview) {
      setImportMessage({ kind: "error", text: "Preview the import before applying." });
      return;
    }
    setImportBusy(true);
    setImportMessage(null);
    try {
      const result = await runMutation(
        (operationId) =>
          applyImport(
            {
              format: preview.format,
              content: importContent,
              fingerprint: preview.content_fingerprint,
            },
            operationId,
          ),
        { successToast: "Import applied", undoLabel: "Import" },
      );
      if (!result) {
        setImportMessage({ kind: "error", text: "Import could not be applied." });
        return;
      }
      setImportMessage({
        kind: "success",
        text: `Imported ${preview.drafts.length} task${preview.drafts.length === 1 ? "" : "s"}.`,
      });
      setPreview(null);
      setImportContent(null);
      setImportFileName(null);
      if (importInputRef.current) importInputRef.current.value = "";
      refreshCatalog();
    } catch (error) {
      setImportMessage({
        kind: "error",
        text: error instanceof ApiError ? error.message : "Import apply failed.",
      });
    } finally {
      setImportBusy(false);
    }
  }, [importContent, preview, runMutation, refreshCatalog]);

  const handleExport = useCallback(async () => {
    setExportBusy(true);
    setExportMessage(null);
    try {
      if (native) {
        const extension = exportFormat === "markdown" ? "md" : exportFormat;
        const saved = await downloadDesktopArtifact(`junban-tasks.${extension}`, () =>
          exportTasks({ format: exportFormat }),
        );
        showToast("success", `Saved ${saved} to Downloads`);
        return;
      }
      downloadBlob(await exportTasks({ format: exportFormat }));
      showToast("success", "Export downloaded");
    } catch (error) {
      setExportMessage(
        error instanceof Error && (native || error instanceof ApiError)
          ? error.message
          : "Export failed.",
      );
    } finally {
      setExportBusy(false);
    }
  }, [exportFormat, native, showToast]);

  const handleBackup = useCallback(async () => {
    setBackupBusy(true);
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
      setBackupBusy(false);
    }
  }, [native]);

  const handleCheck = async (file: File) => {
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
    }
  };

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

  const confirmRestore = useCallback(async () => {
    if (!stagedRestoreFile || restoreBusy) return;
    setRestoreBusy(true);
    setRestoreMessage(null);
    try {
      const result = await restoreBackup(stagedRestoreFile);
      if (!result.restart_required) {
        setRestoreMessage({ kind: "warning", text: unconfirmedRestore });
        return;
      }
      enterRestartRequired();
      setRestartRequired(true);
      setRestoreMessage({
        kind: "warning",
        text: "Restore complete. Restart Junban to continue.",
      });
    } catch (error) {
      const refusal = error instanceof ApiError ? restoreRefusal(error) : null;
      if (refusal) {
        setRestoreMessage({ kind: "error", text: refusal });
        return;
      }
      const code = error instanceof ApiError ? error.code : null;
      if (code === "restore_rolled_back") {
        setRestartRequired(true);
        setRestoreMessage({
          kind: "error",
          text: "Restore failed. Your original tasks and settings are back. Restart Junban before trying again.",
        });
        return;
      }
      if (code === "recovery_required") {
        setRestartRequired(true);
        setRestoreMessage({
          kind: "error",
          text: "Restore failed. Junban needs recovery. Ask the person running Junban for help.",
        });
        return;
      }
      const stoppedBeforeReplacement =
        code === "maintenance_ai_timeout" ||
        code === "maintenance_forwarder_timeout" ||
        code === "maintenance_drain_timeout";
      const needsRestart =
        stoppedBeforeReplacement ||
        code === "restart_required" ||
        (await getHealth().then(
          (health) => health.restart_required,
          () => false,
        ));
      setRestartRequired(needsRestart);
      if (stoppedBeforeReplacement) {
        setRestoreMessage({
          kind: "error",
          text: "The restore stopped before replacing your tasks. Restart Junban before trying again.",
        });
      } else if (code === "storage_unavailable" || code === "storage_error") {
        setRestoreMessage({
          kind: "error",
          text: needsRestart
            ? "Junban couldn’t finish restoring. Restart Junban and check your tasks before trying again."
            : "Couldn’t finish restoring. Check your tasks before trying again.",
        });
      } else {
        setRestoreMessage({
          kind: "warning",
          text: needsRestart
            ? "Couldn’t confirm the restore. Restart Junban and check your tasks before trying again."
            : unconfirmedRestore,
        });
      }
    } finally {
      setRestoreBusy(false);
      setStagedRestoreFile(null);
    }
  }, [stagedRestoreFile, restoreBusy, enterRestartRequired]);

  const restart = async () => {
    setRestarting(true);
    try {
      await desktop.restart();
    } catch {
      setRestarting(false);
      setRestoreMessage({
        kind: "error",
        text: "Couldn’t restart Junban. Quit and open it again.",
      });
    }
  };

  return (
    <div className="space-y-8">
      <div className="max-w-2xl">
        <h2 className="text-lg font-semibold text-on-surface">Data</h2>
        <p className="mt-1 text-sm text-on-surface-muted">Back up, import, or export your tasks.</p>
      </div>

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
            logs and plugin files are not. Keep your backup private and your plugin files
            separately. After a restore, check your plugins before turning them on again.
          </p>
        </details>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-desktop-download={native || undefined}
            disabled={dataDisabled}
            aria-busy={backupBusy}
            onClick={() => void handleBackup()}
            className={`min-h-11 max-sm:w-full ${primaryButtonClass(dataDisabled)}`}
          >
            {backupBusy ? "Creating backup…" : "Create backup"}
          </button>
          <button
            type="button"
            disabled={dataDisabled}
            aria-busy={checkingName !== null}
            aria-describedby={checkHelpId}
            onClick={() => checkInputRef.current?.click()}
            className={`min-h-11 max-sm:w-full ${secondaryButtonClass(dataDisabled)}`}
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
              if (file && !dataDisabled) void handleCheck(file);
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
                  disabled={dataDisabled}
                  onClick={() => checkInputRef.current?.click()}
                  className={`mt-2 min-h-11 ${secondaryButtonClass(dataDisabled)}`}
                >
                  Choose another file
                </button>
              )}
            </SettingsStatusBanner>
          )
        )}
      </section>

      <section className="space-y-4">
        <h3 className="text-base font-semibold text-on-surface">Import</h3>
        <label className="block max-w-md space-y-1.5">
          <span className="text-sm text-on-surface">Format</span>
          <select
            value={importFormat}
            onChange={(event) => {
              setImportFormat(event.target.value as TransferFormatDto);
              setPreview(null);
            }}
            className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-on-surface"
          >
            {IMPORT_FORMATS.map((format) => (
              <option key={format.value} value={format.value}>
                {format.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block max-w-md space-y-1.5">
          <span className="text-sm text-on-surface">File</span>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.csv,.md,.markdown,.txt,application/json,text/csv,text/markdown,text/plain"
            onChange={(event) => void handleImportFile(event.target.files?.[0] ?? null)}
            className="block w-full text-sm text-on-surface file:mr-3 file:rounded-md file:border-0 file:bg-surface-tertiary file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-on-surface"
          />
          <span className="text-xs text-on-surface-muted">
            {importFileName ? `Selected: ${importFileName}` : "Choose a transfer file"}
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!importContent || importBusy}
            onClick={() => void handlePreview()}
            className={secondaryButtonClass(!importContent || importBusy)}
          >
            {importBusy && !preview ? "Previewing…" : "Preview"}
          </button>
          <button
            type="button"
            disabled={!preview || importBusy}
            onClick={() => void handleApply()}
            className={primaryButtonClass(!preview || importBusy)}
          >
            {importBusy && preview ? "Applying…" : "Apply import"}
          </button>
        </div>
        {importMessage && (
          <SettingsStatusBanner kind={importMessage.kind}>
            {importMessage.text}
          </SettingsStatusBanner>
        )}
        {preview && (
          <div className="space-y-2 rounded-lg border border-border bg-surface-secondary p-3 text-sm">
            <p className="font-medium text-on-surface">
              {preview.drafts.length} task{preview.drafts.length === 1 ? "" : "s"} ready
            </p>
            {preview.warnings.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-on-surface-secondary">
                {preview.warnings.slice(0, 12).map((warning, index) => (
                  <li key={`${warning.line}-${index}`}>
                    Line {warning.line}: {warning.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <h3 className="text-base font-semibold text-on-surface">Export</h3>
        <label className="block max-w-md space-y-1.5">
          <span className="text-sm text-on-surface">Format</span>
          <select
            value={exportFormat}
            onChange={(event) => setExportFormat(event.target.value as "json" | "csv" | "markdown")}
            className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-on-surface"
          >
            {EXPORT_FORMATS.map((format) => (
              <option key={format.value} value={format.value}>
                {format.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          data-desktop-download={native || undefined}
          disabled={dataDisabled}
          onClick={() => void handleExport()}
          className={primaryButtonClass(dataDisabled)}
        >
          {exportBusy ? "Exporting…" : "Export"}
        </button>
        {exportMessage && <SettingsStatusBanner kind="error">{exportMessage}</SettingsStatusBanner>}
      </section>

      <section className="space-y-4">
        <h3 className="text-base font-semibold text-on-surface">Restore</h3>
        <p className="max-w-lg text-sm text-on-surface-muted">
          Restoring replaces your current tasks and settings. You’ll need to restart Junban.
        </p>
        <button
          ref={restoreButtonRef}
          type="button"
          disabled={dataDisabled}
          onClick={() => restoreInputRef.current?.click()}
          className={`min-h-11 max-sm:w-full ${secondaryButtonClass(dataDisabled)}`}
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
            if (!dataDisabled) stageRestoreFile(file);
          }}
        />
        {restoreMessage && (
          <SettingsStatusBanner kind={restoreMessage.kind}>
            <p>{restoreMessage.text}</p>
            {restartRequired && !native && (
              <p className="mt-2">
                Stop and start Junban on the computer running it, then reconnect.
              </p>
            )}
            {restartRequired && native && (
              <button
                type="button"
                onClick={() => void restart()}
                disabled={restarting}
                className={`mt-2 min-h-11 ${secondaryButtonClass(restarting)}`}
              >
                {restarting ? "Restarting Junban…" : "Restart Junban"}
              </button>
            )}
          </SettingsStatusBanner>
        )}
      </section>

      <div className="[overflow-wrap:anywhere]">
        <ConfirmDialog
          open={stagedRestoreFile !== null}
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
    </div>
  );
}
