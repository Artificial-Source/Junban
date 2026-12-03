import { useEffect, useRef } from "react";
import {
  ApiError,
  applyImport,
  previewImport,
  type TransferFormatDto,
  type TransferPreviewResponse,
} from "../../../api/client";
import { useFormDraft, useWorkspace } from "../../../context/WorkspaceContext";
import { formatMutationError } from "../../../hooks/useMutations";
import { SettingsStatusBanner } from "../settingsComponents";
import { primaryButtonClass, secondaryButtonClass } from "../settingsHelpers";
import type { DataSectionProps } from "./shared";

const IMPORT_FORMATS: { value: TransferFormatDto; label: string }[] = [
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
  { value: "markdown", label: "Markdown" },
  { value: "todoist_json", label: "Todoist JSON" },
];

type ImportDraft = {
  format: TransferFormatDto;
  file: { name: string; content: string } | null;
  preview: TransferPreviewResponse | null;
  operationId: string | null;
  message: { kind: "error" | "success" | "info"; text: string } | null;
};

const emptyDraft: ImportDraft = {
  format: "json",
  file: null,
  preview: null,
  operationId: null,
  message: null,
};

export function ImportSection({ busy, setBusy, disabled }: DataSectionProps) {
  const { submitMutation, retryMutation, mutationOperations, refreshCatalog } = useWorkspace();
  const [draft, setDraft] = useFormDraft("data.import", emptyDraft);
  const { file, preview, operationId } = draft;
  const message =
    operationId !== null && busy !== "apply"
      ? {
          kind: "warning" as const,
          text: "Couldn’t confirm the import. Check your list before applying again.",
        }
      : draft.message;
  const canRetry = operationId !== null && mutationOperations[operationId]?.canRetry === true;
  const editDisabled = disabled || canRetry;
  const previewDisabled = !file?.content || editDisabled;
  const importInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!file && importInputRef.current) importInputRef.current.value = "";
  }, [file]);

  async function selectFile(selected: File | undefined) {
    setBusy("read");
    try {
      const file = selected ? { name: selected.name, content: await selected.text() } : null;
      setDraft({ ...emptyDraft, format: draft.format, file });
    } catch {
      setDraft({
        ...emptyDraft,
        format: draft.format,
        message: { kind: "error", text: "Could not read the selected file." },
      });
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
      updatePreview(result, {
        kind: "info",
        text: `Preview ready: ${count} task${count === 1 ? "" : "s"}${warnings ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""}.`,
      });
    } catch (error) {
      updatePreview(null, {
        kind: "error",
        text: error instanceof ApiError ? error.message : "Import preview failed.",
      });
    } finally {
      setBusy(null);
    }
  }

  function applyPreview(content: string, preview: TransferPreviewResponse) {
    const body = { format: preview.format, content, fingerprint: preview.content_fingerprint };
    return submitMutation(
      (id, epoch) => {
        setDraft((current) => ({ ...current, operationId: id, message: null }));
        return applyImport(body, id, epoch);
      },
      {
        replay: true,
        successToast: "Import applied",
        undoLabel: "Import",
        onConfirmed: ({ event }) => {
          const count = preview.drafts.length;
          setDraft((current) => {
            if (current.operationId !== event.operation_id) return current;
            return {
              ...emptyDraft,
              format: preview.format,
              message: {
                kind: "success",
                text: `Imported ${count} task${count === 1 ? "" : "s"}.`,
              },
            };
          });
          refreshCatalog();
        },
      },
    );
  }

  async function handleApply() {
    if (!file || !preview || disabled) return;
    setBusy("apply");
    try {
      const outcome = canRetry
        ? await retryMutation(operationId)
        : await applyPreview(file.content, preview);
      if (outcome.status === "rejected") {
        setDraft((current) => ({
          ...current,
          operationId: null,
          message: { kind: "error", text: formatMutationError(outcome.error) },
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
          value={draft.format}
          disabled={editDisabled}
          onChange={(event) => {
            setDraft({
              ...draft,
              format: event.target.value as TransferFormatDto,
              preview: null,
              operationId: null,
              message: null,
            });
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
      </div>
      {message && <SettingsStatusBanner kind={message.kind}>{message.text}</SettingsStatusBanner>}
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
  );
}
