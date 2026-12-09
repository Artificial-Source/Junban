import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  clearDiagnostics,
  getDiagnostics,
  type DiagnosticEntry,
  type DiagnosticSeverity,
} from "../../api/client";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { SegmentedControl } from "../../components/SegmentedControl";
import { useWorkspace } from "../../context/WorkspaceContext";
import { isDesktop } from "../../desktop/bridge";
import { SoftwareCredits } from "../../desktop/DesktopAbout";
import {
  buildSupportReport,
  clearFrontendErrors,
  formatCount,
  getFrontendErrors,
  junbanVersion,
  subscribeFrontendErrors,
  type SupportCounts,
} from "../../lib/supportReport";
import { SettingsStatusBanner } from "./settingsComponents";
import { primaryButtonClass, secondaryButtonClass } from "./settingsHelpers";

type SeverityFilter = "all" | DiagnosticSeverity;
type SupportSnapshot = { entries: DiagnosticEntry[]; counts?: SupportCounts | null };

const FILTERS: { value: SeverityFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "info", label: "Info" },
  { value: "warning", label: "Warning" },
  { value: "error", label: "Error" },
];

function severityClass(severity: DiagnosticSeverity): string {
  switch (severity) {
    case "error":
      return "text-error";
    case "warning":
      return "text-on-surface";
    default:
      return "text-on-surface-secondary";
  }
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function DiagnosticsTab() {
  const { showToast } = useWorkspace();
  const [snapshot, setSnapshot] = useState<SupportSnapshot | null>(null);
  const frontend = useSyncExternalStore(subscribeFrontendErrors, getFrontendErrors);
  const [manualReport, setManualReport] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const manualField = useRef<HTMLTextAreaElement>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<SeverityFilter>("all");
  const busy = loading || clearing || copying;
  const hasEntries = Boolean(snapshot?.entries.length || frontend.length);
  const desktop = isDesktop();

  useEffect(() => {
    if (manualReport !== null) {
      manualField.current?.focus();
      manualField.current?.select();
    }
  }, [manualReport]);

  async function copyReport() {
    const text = buildSupportReport({
      entries: snapshot?.entries ?? null,
      counts: snapshot?.counts ?? null,
      desktop,
    });
    setCopying(true);
    setCopied(false);
    setManualReport(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setManualReport(text);
    } finally {
      setCopying(false);
    }
  }

  function refresh() {
    setManualReport(null);
    setCopied(false);
    setError(null);
    setLoading(true);
    setRefreshKey((key) => key + 1);
  }

  useEffect(() => {
    let current = true;
    void getDiagnostics().then(
      (response) => {
        if (!current) return;
        setSnapshot(response);
        setLoading(false);
      },
      () => {
        if (!current) return;
        setError("Server diagnostics are unavailable. Refresh to try again.");
        setSnapshot(null);
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [refreshKey]);

  const filtered = useMemo(() => {
    const entries = snapshot?.entries ?? [];
    return filter === "all" ? entries : entries.filter((entry) => entry.severity === filter);
  }, [snapshot, filter]);

  async function handleClearConfirm() {
    if (clearing) return;
    setClearing(true);
    setError(null);
    setManualReport(null);
    setCopied(false);
    clearFrontendErrors();
    try {
      await clearDiagnostics();
      showToast("success", "Diagnostics cleared");
      setConfirmClearOpen(false);
      refresh();
    } catch {
      setSnapshot(null);
      setError(
        "Frontend errors cleared. Could not confirm that server events were cleared. Refresh to check.",
      );
      setConfirmClearOpen(false);
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold text-on-surface">Diagnostics</h2>
          <p className="mt-1 text-sm text-on-surface-muted">
            Review recent events or copy a support report. Nothing is sent automatically.
          </p>
          <p role="status" className="text-sm text-on-surface-secondary">
            {copied
              ? "Support report copied."
              : manualReport !== null
                ? "Clipboard unavailable. Copy the selected report manually."
                : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void copyReport()}
            className={primaryButtonClass(busy)}
          >
            Copy report
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={refresh}
            className={secondaryButtonClass(busy)}
          >
            Refresh
          </button>
          <button
            type="button"
            disabled={busy || !hasEntries}
            onClick={() => setConfirmClearOpen(true)}
            className={secondaryButtonClass(busy || !hasEntries)}
          >
            {clearing ? "Clearing…" : "Clear"}
          </button>
        </div>
      </div>

      {error && <SettingsStatusBanner kind="error">{error}</SettingsStatusBanner>}
      {manualReport !== null && (
        <label className="mt-2 block text-sm font-medium text-on-surface">
          Support report
          <textarea
            ref={manualField}
            value={manualReport}
            readOnly
            rows={8}
            className="mt-1 block w-full resize-y rounded-lg border border-border bg-surface-secondary p-3 font-mono text-xs text-on-surface-secondary focus-visible:outline-2 focus-visible:outline-focus"
          />
        </label>
      )}

      <section>
        <h3 className="mb-2 text-sm font-semibold text-on-surface">System information</h3>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm text-on-surface-secondary">
          <dt>Version</dt>
          <dd>{junbanVersion}</dd>
          <dt>Runtime</dt>
          <dd>{desktop ? "Tauri desktop" : "Web browser"}</dd>
          <dt>Tasks</dt>
          <dd>{loading ? "Loading…" : formatCount(snapshot?.counts?.tasks)}</dd>
          <dt>Installed plugins</dt>
          <dd>{loading ? "Loading…" : formatCount(snapshot?.counts?.plugins)}</dd>
        </dl>
      </section>

      <SegmentedControl
        label="Severity filter"
        options={FILTERS}
        value={filter}
        onChange={setFilter}
      />
      {(filter === "all" || filter === "error") && frontend.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-on-surface">
            Frontend errors in this tab
          </h3>
          <ul className="max-h-40 overflow-y-auto rounded-lg border border-border px-3 py-1">
            {frontend.map(({ time, code }, index) => (
              <li key={`${time}-${index}`} className="flex flex-wrap items-baseline gap-x-3 py-1">
                <code className="text-xs text-on-surface">{code}</code>
                <span className="text-xs text-on-surface-muted">
                  {new Date(time).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="mb-2 text-sm font-semibold text-on-surface">Server events</h3>

        {loading ? (
          <p className="text-sm text-on-surface-muted">Loading diagnostics…</p>
        ) : snapshot === null ? null : filtered.length === 0 ? (
          <p className="text-sm text-on-surface-muted">
            {snapshot.entries.length === 0
              ? "No diagnostic entries."
              : "No entries match this filter."}
          </p>
        ) : (
          <ul
            className="max-h-[28rem] space-y-2 overflow-y-auto rounded-lg border border-border p-2"
            aria-label="Diagnostic entries"
          >
            {filtered.map((entry, index) => (
              <li
                key={`${entry.timestamp}-${entry.code}-${index}`}
                className="rounded-md border border-border/70 bg-surface-secondary px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span
                    className={`text-xs font-semibold tracking-wide uppercase ${severityClass(entry.severity)}`}
                  >
                    {entry.severity}
                  </span>
                  <span className="font-mono text-xs text-on-surface">{entry.code}</span>
                  <span className="text-xs text-on-surface-muted">
                    {formatTimestamp(entry.timestamp)}
                  </span>
                  {entry.request_id && (
                    <span className="font-mono text-[0.6875rem] text-on-surface-muted">
                      req {entry.request_id}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-on-surface-secondary">{entry.message}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <SoftwareCredits />

      <ConfirmDialog
        open={confirmClearOpen}
        title="Clear diagnostics?"
        message="Clear server events for this workspace and frontend errors in this tab? This cannot be undone."
        confirmLabel="Clear diagnostics"
        cancelLabel="Cancel"
        danger
        pending={clearing}
        onConfirm={() => void handleClearConfirm()}
        onCancel={() => {
          if (!clearing) setConfirmClearOpen(false);
        }}
      />
    </div>
  );
}
