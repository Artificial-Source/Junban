import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  applyImport,
  previewImport,
  type MutationResponse,
  type TransferFormatDto,
  type TransferPreviewResponse,
} from "../../../api/client";
import { useFormDraft, useWorkspace } from "../../../context/WorkspaceContext";
import { formatMutationError, isBusy } from "../../../hooks/useMutations";
import { SettingsStatusBanner } from "../settingsComponents";
import { primaryButtonClass, secondaryButtonClass } from "../settingsHelpers";
import type { DataSectionProps } from "./shared";

const IMPORT_FORMATS: { value: TransferFormatDto; label: string }[] = [
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
  { value: "markdown", label: "Markdown" },
  { value: "todoist_json", label: "Todoist JSON" },
];

// The transfer parser accepts up to 8 MiB of UTF-8 content.
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;
const busyImport = "Junban is busy, so nothing was imported. Try again in a moment.";
const checkBeforeApplying = "Couldn’t confirm the import. Check your list before applying again.";
type Notice = { kind: "error" | "warning" | "success" | "info"; text: string };

type ImportDraft = {
  format: TransferFormatDto;
  file: { name: string; content: string } | null;
  preview: {
    format: TransferFormatDto;
    fingerprint: string;
    count: number;
    warnings: TransferPreviewResponse["warnings"];
  } | null;
  operationId: string | null;
  message: Notice | null;
};

const emptyDraft: ImportDraft = {
  format: "json",
  file: null,
  preview: null,
  operationId: null,
  message: null,
};

// These callbacks outlive the form. Only the replay itself needs the file contents.
function importCallbacks(setDraft: (update: (draft: ImportDraft) => ImportDraft) => void) {
  return {
    replay: true,
    successToast: "Import applied",
    undoLabel: "Import",
    onConfirmed: ({ event }: MutationResponse) => {
      setDraft((draft) => (draft.operationId === event.operation_id ? emptyDraft : draft));
    },
    onExpired: (id: string) => {
      setDraft((draft) =>
        draft.operationId === id
          ? {
              ...emptyDraft,
              operationId: id,
              message: {
                kind: "warning",
                text: `${checkBeforeApplying} Choose the file again if you still need to import it.`,
              },
            }
          : draft,
      );
    },
  };
}

export function ImportSection({ busy, setBusy, disabled }: DataSectionProps) {
  const { submitMutation, retryMutation, forgetMutation, mutationOperations } = useWorkspace();
  const [draft, setDraft] = useFormDraft(
    "data.import",
    emptyDraft,
    (value) => value.file !== null && value.operationId !== null,
  );
  const [format, setFormat] = useState(draft.format);
  const [notice, setNotice] = useState<Notice | null>(null);
  const { file, preview, operationId } = draft;
  const message =
    file && operationId !== null && busy !== "apply"
      ? {
          kind: "warning" as const,
          text: checkBeforeApplying,
        }
      : (draft.message ?? notice);
  const canRetry = operationId !== null && mutationOperations[operationId]?.canRetry === true;
  const editDisabled = disabled || canRetry;
  const previewDisabled = !file?.content || editDisabled;
  const importInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!file && importInputRef.current) importInputRef.current.value = "";
  }, [file]);

  function clearFile() {
    if (operationId) forgetMutation(operationId);
    setDraft(emptyDraft);
    setNotice(operationId ? { kind: "warning", text: checkBeforeApplying } : null);
    if (importInputRef.current) importInputRef.current.value = "";
  }

  async function selectFile(selected: File | undefined) {
    if (!selected) {
      clearFile();
      return;
    }
    if (selected.size === 0 || selected.size > MAX_IMPORT_BYTES) {
      clearFile();
      setNotice({
        kind: "error",
        text:
          selected.size === 0
            ? "This file is empty. Choose a file with tasks to import."
            : "This file is too large. Choose a file of 8 MiB or less.",
      });
      return;
    }
    setNotice(null);
    setBusy("read");
    try {
      const file = { name: selected.name, content: await selected.text() };
      setDraft({ ...emptyDraft, format, file });
    } catch {
      clearFile();
      setNotice({ kind: "error", text: "Could not read the selected file." });
    } finally {
      setBusy(null);
    }
  }

  async function handlePreview() {
    if (!file) return;
    setBusy("preview");
    function updatePreview(preview: ImportDraft["preview"], message: ImportDraft["message"]) {
      setDraft((current) => (current.file === file ? { ...current, preview, message } : current));
    }
    updatePreview(null, null);
    try {
      const result = await previewImport({ format: draft.format, content: file.content });
      const count = result.drafts.length;
      const warnings = result.warnings.length;
      updatePreview(
        {
          count,
          warnings: result.warnings.slice(0, 12),
          format: result.format,
          fingerprint: result.content_fingerprint,
        },
        {
          kind: "info",
          text: `Preview ready: ${count} task${count === 1 ? "" : "s"}${warnings ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}.`,
        },
      );
    } catch (error) {
      updatePreview(null, {
        kind: "error",
        text: isBusy(error)
          ? busyImport
          : error instanceof ApiError
            ? error.message
            : "Import preview failed.",
      });
    } finally {
      setBusy(null);
    }
  }

  function applyPreview(content: string, preview: NonNullable<ImportDraft["preview"]>) {
    const body = { format: preview.format, content, fingerprint: preview.fingerprint };
    return submitMutation((id, epoch) => {
      setDraft((current) => ({ ...current, operationId: id, message: null }));
      return applyImport(body, id, epoch);
    }, importCallbacks(setDraft));
  }

  async function handleApply() {
    if (!file || !preview || disabled) return;
    setBusy("apply");
    setNotice(null);
    try {
      const outcome = canRetry
        ? await retryMutation(operationId)
        : await applyPreview(file.content, preview);
      if (outcome.status === "confirmed") {
        setNotice({
          kind: "success",
          text: `Imported ${preview.count} task${preview.count === 1 ? "" : "s"}.`,
        });
      } else if (outcome.status === "rejected") {
        setDraft((current) => ({
          ...current,
          operationId: null,
          message: {
            kind: "error",
            text: isBusy(outcome.error) ? busyImport : formatMutationError(outcome.error),
          },
        }));
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="space-y-4">
      <h3 className="text-base font-semibold text-on-surface">Import</h3>
      <label className="block max-w-md space-y-1.5">
        <span className="text-sm text-on-surface">Format</span>
        <select
          value={file ? draft.format : format}
          disabled={editDisabled}
          onChange={(event) => {
            const next = event.target.value as TransferFormatDto;
            setFormat(next);
            setNotice(null);
            setDraft(
              file
                ? { ...draft, format: next, preview: null, operationId: null, message: null }
                : emptyDraft,
            );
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
          disabled={editDisabled}
          onChange={(event) => void selectFile(event.target.files?.[0])}
          className="block w-full text-sm text-on-surface file:mr-3 file:rounded-md file:border-0 file:bg-surface-tertiary file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-on-surface"
        />
        <span className="text-xs text-on-surface-muted">
          {file ? `Selected: ${file.name}` : "Choose a transfer file"}
        </span>
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={previewDisabled}
          onClick={() => void handlePreview()}
          className={secondaryButtonClass(previewDisabled)}
        >
          {busy === "preview" ? "Previewing…" : "Preview"}
        </button>
        <button
          type="button"
          disabled={!preview || disabled}
          onClick={() => void handleApply()}
          className={primaryButtonClass(!preview || disabled)}
        >
          {busy === "apply" ? "Applying…" : canRetry ? "Retry same import" : "Apply import"}
        </button>
        {file && (
          <button
            type="button"
            disabled={disabled}
            onClick={clearFile}
            className={secondaryButtonClass(disabled)}
          >
            Clear file
          </button>
        )}
      </div>
      {message && <SettingsStatusBanner kind={message.kind}>{message.text}</SettingsStatusBanner>}
      {preview && (
        <div className="space-y-2 rounded-lg border border-border bg-surface-secondary p-3 text-sm">
          <p className="font-medium text-on-surface">
            {preview.count} task{preview.count === 1 ? "" : "s"} ready
          </p>
          {preview.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-on-surface-secondary">
              {preview.warnings.map((warning, index) => (
                <li key={`${warning.line}-${index}`}>
                  Line {warning.line}: {warning.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
