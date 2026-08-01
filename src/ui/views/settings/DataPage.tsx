/**
 * Data — import preview/apply, export download, complete backup/restore.
 */
import { useCallback, useRef, useState } from "react";
import {
  ApiError,
  applyImport,
  createBackup,
  exportTasks,
  previewImport,
  restoreBackup,
  type TransferFormatDto,
  type TransferPreviewResponse,
} from "../../api/client";
import { useWorkspace } from "../../context/WorkspaceContext";
import type { SettingsSection } from "../../hooks/useRouting";
import {
  Field,
  SelectField,
  SettingsCard,
  SettingsShell,
  StatusBanner,
} from "./settingsShared";
import { downloadBlob, primaryButtonClass, secondaryButtonClass } from "./settingsHelpers";

const IMPORT_FORMATS: { value: TransferFormatDto; label: string }[] = [
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
  { value: "markdown", label: "Markdown" },
  { value: "todoist_json", label: "Todoist JSON" },
];

const EXPORT_FORMATS: { value: "json" | "csv" | "markdown"; label: string; extension: string }[] = [
  { value: "json", label: "JSON", extension: "json" },
  { value: "csv", label: "CSV", extension: "csv" },
  { value: "markdown", label: "Markdown", extension: "md" },
];

async function readFileText(file: File): Promise<string> {
  return file.text();
}

export function DataPage({
  onNavigateSection,
}: {
  onNavigateSection: (section: SettingsSection) => void;
}) {
  const { runMutation, showToast, refreshCatalog } = useWorkspace();
  const importInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const [importFormat, setImportFormat] = useState<TransferFormatDto>("json");
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importContent, setImportContent] = useState<string | null>(null);
  const [preview, setPreview] = useState<TransferPreviewResponse | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importMessage, setImportMessage] = useState<{ kind: "error" | "success" | "info"; text: string } | null>(
    null,
  );

  const [exportFormat, setExportFormat] = useState<"json" | "csv" | "markdown">("json");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState<{
    kind: "error" | "success" | "info" | "warning";
    text: string;
  } | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);

  const handleImportFile = useCallback(async (file: File | null) => {
    setPreview(null);
    setImportMessage(null);
    if (!file) {
      setImportFileName(null);
      setImportContent(null);
      return;
    }
    try {
      const text = await readFileText(file);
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
          result.warnings.length > 0 ? `, ${result.warnings.length} warning${result.warnings.length === 1 ? "" : "s"}` : ""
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
      const artifact = await exportTasks({ format: exportFormat });
      downloadBlob(artifact);
      showToast("success", "Export downloaded");
    } catch (error) {
      setExportMessage(error instanceof ApiError ? error.message : "Export failed.");
    } finally {
      setExportBusy(false);
    }
  }, [exportFormat, showToast]);

  const handleBackup = useCallback(async () => {
    setBackupBusy(true);
    setBackupMessage(null);
    try {
      const artifact = await createBackup();
      downloadBlob(artifact);
      setBackupMessage({ kind: "success", text: "Backup downloaded." });
      showToast("success", "Backup downloaded");
    } catch (error) {
      setBackupMessage({
        kind: "error",
        text: error instanceof ApiError ? error.message : "Backup failed.",
      });
    } finally {
      setBackupBusy(false);
    }
  }, [showToast]);

  const handleRestoreFile = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setRestoreBusy(true);
      setBackupMessage(null);
      setRestartRequired(false);
      try {
        const result = await restoreBackup(file);
        if (result.restart_required) {
          setRestartRequired(true);
          setBackupMessage({
            kind: "warning",
            text: "Restore completed. Restart the server before continuing.",
          });
          showToast("info", "Restart required after restore");
        } else {
          setBackupMessage({ kind: "success", text: "Restore completed." });
          showToast("success", "Restore completed");
          refreshCatalog();
        }
      } catch (error) {
        setBackupMessage({
          kind: "error",
          text: error instanceof ApiError ? error.message : "Restore failed.",
        });
      } finally {
        setRestoreBusy(false);
        if (restoreInputRef.current) restoreInputRef.current.value = "";
      }
    },
    [refreshCatalog, showToast],
  );

  return (
    <SettingsShell
      title="Data"
      description="Import, export, and complete profile backup"
      section="data"
      onNavigateSection={onNavigateSection}
    >
      <div className="space-y-5">
        <SettingsCard title="Import" description="Preview a file, then apply when the draft looks right">
          <SelectField
            id="import-format"
            label="Format"
            value={importFormat}
            options={IMPORT_FORMATS}
            onChange={(value) => {
              setImportFormat(value as TransferFormatDto);
              setPreview(null);
            }}
          />
          <Field id="import-file" label="File" hint={importFileName ? `Selected: ${importFileName}` : "Choose a transfer file"}>
            <input
              ref={importInputRef}
              id="import-file"
              type="file"
              accept=".json,.csv,.md,.markdown,.txt,application/json,text/csv,text/markdown,text/plain"
              onChange={(event) => void handleImportFile(event.target.files?.[0] ?? null)}
              className="block w-full max-w-md text-sm text-on-surface file:mr-3 file:rounded-md file:border-0 file:bg-surface-tertiary file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-on-surface"
            />
          </Field>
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
          {importMessage && <StatusBanner kind={importMessage.kind}>{importMessage.text}</StatusBanner>}
          {preview && (
            <div className="space-y-2 rounded-lg border border-border bg-surface-secondary p-3 text-sm">
              <p className="font-medium text-on-surface">
                {preview.drafts.length} task{preview.drafts.length === 1 ? "" : "s"} ready
              </p>
              {preview.project_names.length > 0 && (
                <p className="text-on-surface-secondary">
                  Projects: {preview.project_names.slice(0, 8).join(", ")}
                  {preview.project_names.length > 8 ? "…" : ""}
                </p>
              )}
              {preview.tag_names.length > 0 && (
                <p className="text-on-surface-secondary">
                  Tags: {preview.tag_names.slice(0, 8).join(", ")}
                  {preview.tag_names.length > 8 ? "…" : ""}
                </p>
              )}
              {preview.warnings.length > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-on-surface-secondary">
                  {preview.warnings.slice(0, 12).map((warning, index) => (
                    <li key={`${warning.line}-${index}`}>
                      Line {warning.line}: {warning.message}
                    </li>
                  ))}
                  {preview.warnings.length > 12 && (
                    <li>{preview.warnings.length - 12} more warning(s)…</li>
                  )}
                </ul>
              )}
              {preview.drafts.length > 0 && (
                <ul className="max-h-40 space-y-1 overflow-y-auto border-t border-border pt-2 text-on-surface-secondary">
                  {preview.drafts.slice(0, 20).map((draft) => (
                    <li key={`${draft.line}-${draft.title}`} className="truncate">
                      <span className="text-on-surface-muted">L{draft.line}</span> {draft.title}
                    </li>
                  ))}
                  {preview.drafts.length > 20 && (
                    <li className="text-on-surface-muted">
                      +{preview.drafts.length - 20} more task(s)
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}
        </SettingsCard>

        <SettingsCard title="Export" description="Download tasks in a portable format">
          <SelectField
            id="export-format"
            label="Format"
            value={exportFormat}
            options={EXPORT_FORMATS.map(({ value, label }) => ({ value, label }))}
            onChange={(value) => setExportFormat(value as "json" | "csv" | "markdown")}
          />
          <button
            type="button"
            disabled={exportBusy}
            onClick={() => void handleExport()}
            className={primaryButtonClass(exportBusy)}
          >
            {exportBusy ? "Exporting…" : "Export"}
          </button>
          {exportMessage && <StatusBanner kind="error">{exportMessage}</StatusBanner>}
        </SettingsCard>

        <SettingsCard
          title="Backup"
          description="Complete profile backup excludes access tokens and diagnostics"
        >
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={backupBusy || restoreBusy}
              onClick={() => void handleBackup()}
              className={primaryButtonClass(backupBusy || restoreBusy)}
            >
              {backupBusy ? "Creating backup…" : "Create backup"}
            </button>
            <button
              type="button"
              disabled={backupBusy || restoreBusy}
              onClick={() => restoreInputRef.current?.click()}
              className={secondaryButtonClass(backupBusy || restoreBusy)}
            >
              {restoreBusy ? "Restoring…" : "Restore backup…"}
            </button>
            <input
              ref={restoreInputRef}
              type="file"
              accept=".junban-backup,application/octet-stream"
              className="sr-only"
              onChange={(event) => void handleRestoreFile(event.target.files?.[0] ?? null)}
            />
          </div>
          {backupMessage && <StatusBanner kind={backupMessage.kind}>{backupMessage.text}</StatusBanner>}
          {restartRequired && (
            <StatusBanner kind="warning">
              Restart required. Stop and start the Junban server, then reconnect with your access
              token. Do not continue editing until the restart finishes.
            </StatusBanner>
          )}
        </SettingsCard>
      </div>
    </SettingsShell>
  );
}
