import { useState } from "react";
import { getDiagnosticsSnapshot } from "../../../utils/diagnostics.js";
import {
  clearErrorLog,
  copyTextToClipboard,
  formatErrorLog,
  useErrorLogEntries,
} from "../../errors/error-log.js";

export function ErrorLogPanel() {
  const entries = useErrorLogEntries();
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const diagnostics = getDiagnosticsSnapshot();
  const diagnosticsText = diagnostics.events.length
    ? JSON.stringify(diagnostics.events, null, 2)
    : "No backend diagnostics have been captured.";
  const logText = `${formatErrorLog()}\n\nJunban Backend Diagnostics\n${diagnosticsText}`;

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(logText);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
        <div>
          <h3 className="text-sm font-semibold text-on-surface">Error Logs</h3>
          <p className="text-xs text-on-surface-muted">
            Copy these saved logs into a bug report when Junban shows an error.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="rounded-lg bg-on-surface px-3 py-1.5 text-sm text-surface transition-opacity hover:opacity-90"
          >
            {copyStatus === "copied" ? "Copied" : "Copy Logs"}
          </button>
          <button
            type="button"
            onClick={clearErrorLog}
            disabled={entries.length === 0}
            className="px-3 py-1.5 text-sm border border-border rounded-lg text-on-surface-secondary hover:bg-surface-secondary disabled:opacity-50 disabled:hover:bg-transparent transition-colors"
          >
            Clear
          </button>
        </div>
      </div>
      {copyStatus === "failed" && (
        <p className="mb-2 text-xs text-error">
          Copy failed. Select the log text below and copy it manually.
        </p>
      )}
      <textarea
        readOnly
        value={logText}
        rows={8}
        className="w-full resize-y rounded-lg border border-border bg-surface-secondary p-3 font-mono text-xs text-on-surface-secondary"
        aria-label="Error log output"
      />
    </div>
  );
}
