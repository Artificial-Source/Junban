import { useState, useEffect, useRef, useCallback } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTaskContext } from "../../context/TaskContext.js";
import { api } from "../../api/index.js";
import {
  getEffectiveRemoteApiConfig,
  getRemoteApiConfig,
  normalizeApiBase,
  setRemoteApiConfig,
  supportsLocalDevApiCredentials,
  supportsRemoteApiConfiguration,
  testRemoteApiConnection,
} from "../../api/helpers.js";
import { exportJSON, exportCSV, exportMarkdown, type ExportData } from "../../../core/export.js";
import { parseImport, type ImportPreview } from "../../../core/import.js";
import { SegmentedControl } from "./components.js";
import type { Project, Task } from "../../../core/types.js";
import type { SettingsInitialFocus } from "./types.js";
import { generateOperationIdentity } from "../../../utils/ids.js";

type ServerMode = "local" | "remote";
type StatusMessage = { type: "success" | "error"; text: string } | null;

function isPlainHttpRemoteUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    const hostname = url.hostname.toLowerCase();
    const isLocal =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "0.0.0.0" ||
      hostname === "::1" ||
      hostname === "[::1]" ||
      hostname.startsWith("::ffff:127.0.0.1") ||
      hostname.startsWith("[::ffff:127.0.0.1]");
    const isTailscaleMagicDns = hostname === "ts.net" || hostname.endsWith(".ts.net");
    return url.protocol === "http:" && !isLocal && !isTailscaleMagicDns;
  } catch {
    return false;
  }
}

interface DataTabProps {
  initialFocus?: SettingsInitialFocus;
  onInitialFocusApplied?: () => void;
}

export function DataTab({ initialFocus, onInitialFocusApplied }: DataTabProps) {
  return (
    <>
      <StorageSection />
      <RemoteServerSection
        initialFocus={initialFocus}
        onInitialFocusApplied={onInitialFocusApplied}
      />
      <DataSection />
    </>
  );
}

function StorageSection() {
  const [storageInfo, setStorageInfo] = useState<{ mode: string; path: string } | null>(null);

  useEffect(() => {
    api
      .getStorageInfo()
      .then(setStorageInfo)
      .catch((err: unknown) => console.error("[settings:data] Failed to load storage info:", err));
  }, []);

  return (
    <section className="mb-8">
      <h2 className="text-lg font-semibold mb-3 text-on-surface">Storage</h2>
      {storageInfo ? (
        <div className="space-y-2 max-w-md">
          <div className="flex items-center gap-3">
            <span className="text-sm text-on-surface-secondary">Mode:</span>
            <span className="text-sm font-mono px-2 py-0.5 rounded bg-surface-secondary text-on-surface-secondary">
              {storageInfo.mode === "markdown" ? "Markdown Files" : "SQLite"}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-on-surface-secondary">Path:</span>
            <span className="text-sm font-mono px-2 py-0.5 rounded bg-surface-secondary text-on-surface-secondary">
              {storageInfo.path}
            </span>
          </div>
          <p className="text-xs text-on-surface-muted mt-2">
            {storageInfo.mode === "markdown"
              ? "Tasks are stored as .md files with YAML frontmatter. Git-friendly and human-readable."
              : "Tasks are stored in a local SQLite database. Fast queries and structured data."}
          </p>
          <p className="text-xs text-on-surface-muted">
            Storage mode is set via the STORAGE_MODE environment variable. Switching modes requires
            restart. Data is not automatically migrated — use Export then Import to transfer.
          </p>
        </div>
      ) : (
        <p className="text-sm text-on-surface-muted">Loading storage info...</p>
      )}
    </section>
  );
}

function RemoteServerSection({ initialFocus, onInitialFocusApplied }: DataTabProps) {
  if (supportsRemoteApiConfiguration()) {
    return (
      <ConfigurableRemoteServerSection
        initialFocus={initialFocus}
        onInitialFocusApplied={onInitialFocusApplied}
      />
    );
  }
  if (supportsLocalDevApiCredentials()) {
    return (
      <LocalDevBackendSection
        initialFocus={initialFocus}
        onInitialFocusApplied={onInitialFocusApplied}
      />
    );
  }

  return (
    <section className="mb-8">
      <h2 className="text-lg font-semibold mb-3 text-on-surface">Server Connection</h2>
      <div className="max-w-xl rounded-lg border border-border bg-surface-secondary p-4">
        <p className="text-sm text-on-surface-secondary">
          Packaged desktop builds use direct local data and do not accept arbitrary Remote Server
          endpoints. Remote Server clients are supported in browser and source-run builds.
        </p>
      </div>
    </section>
  );
}

function LocalDevBackendSection({ initialFocus, onInitialFocusApplied }: DataTabProps) {
  const [accessToken, setAccessToken] = useState(getRemoteApiConfig().token);
  const [saveStatus, setSaveStatus] = useState<StatusMessage>(null);
  const accessTokenRef = useRef<HTMLInputElement>(null);
  const initialFocusAppliedRef = useRef(false);

  useEffect(() => {
    if (
      initialFocus !== "server-connection" ||
      initialFocusAppliedRef.current ||
      !accessTokenRef.current
    ) {
      return;
    }

    const accessTokenInput = accessTokenRef.current;
    // Settings' trap establishes its default focus in the same effect flush.
    // Defer until that completes so recovery focus wins after lazy content renders.
    queueMicrotask(() => {
      if (initialFocusAppliedRef.current || !accessTokenInput.isConnected) return;
      initialFocusAppliedRef.current = true;
      accessTokenInput.focus({ preventScroll: true });
      onInitialFocusApplied?.();
    });
  }, [initialFocus, onInitialFocusApplied]);

  const handleSave = () => {
    setRemoteApiConfig({ url: "", token: accessToken });
    setAccessToken(accessToken.trim());
    setSaveStatus({ type: "success", text: "Saved. Reload Junban to use this token." });
  };

  return (
    <section className="mb-8">
      <h2 className="text-lg font-semibold mb-3 text-on-surface">Server Connection</h2>
      <div className="space-y-4 max-w-xl">
        <p className="text-sm text-on-surface-muted">
          Tauri development is pinned to the repository's local Hono backend and isolated
          development profile. Arbitrary Remote Server endpoints are disabled in desktop runtimes.
        </p>
        <label className="block">
          <span className="block text-sm font-medium text-on-surface-secondary mb-1">
            Local development API token
          </span>
          <input
            ref={accessTokenRef}
            type="password"
            value={accessToken}
            onChange={(event) => {
              setAccessToken(event.target.value);
              setSaveStatus(null);
            }}
            autoComplete="off"
            placeholder="API_TOKEN from the local backend"
            className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-surface text-on-surface"
          />
        </label>
        {saveStatus && <p className="text-xs text-success">{saveStatus.text}</p>}
        <div className="flex flex-wrap gap-3">
          <button
            onClick={handleSave}
            className="rounded-lg bg-on-surface px-4 py-2 text-sm text-surface transition-opacity hover:opacity-90"
          >
            Save Token
          </button>
          {saveStatus && (
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-secondary"
            >
              Reload Now
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function ConfigurableRemoteServerSection({ initialFocus, onInitialFocusApplied }: DataTabProps) {
  const initialConfig = getEffectiveRemoteApiConfig();
  const environmentManaged = initialConfig.urlSource === "environment";
  const [mode, setMode] = useState<ServerMode>(
    initialConfig.urlSource === "local" ? "local" : "remote",
  );
  const [serverUrl, setServerUrl] = useState(initialConfig.url);
  const [accessToken, setAccessToken] = useState(initialConfig.token);
  const [testing, setTesting] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<StatusMessage>(null);
  const [saveStatus, setSaveStatus] = useState<StatusMessage>(null);
  const remoteServerRef = useRef<HTMLInputElement>(null);
  const accessTokenRef = useRef<HTMLInputElement>(null);
  const initialFocusAppliedRef = useRef(false);
  const showPlainHttpWarning = mode === "remote" && isPlainHttpRemoteUrl(serverUrl);

  const handleServerModeOptionRef = useCallback(
    (value: ServerMode, element: HTMLInputElement | null) => {
      if (value === "remote") remoteServerRef.current = element;
    },
    [],
  );

  useEffect(() => {
    if (initialFocus !== "server-connection" || initialFocusAppliedRef.current) return;

    const initialFocusTarget =
      !environmentManaged && mode === "local" ? remoteServerRef.current : accessTokenRef.current;
    if (!initialFocusTarget) return;

    // Settings' trap establishes its default focus in the same effect flush.
    // Defer until that completes so recovery focus wins after lazy content renders.
    queueMicrotask(() => {
      if (initialFocusAppliedRef.current || !initialFocusTarget.isConnected) return;
      initialFocusAppliedRef.current = true;
      initialFocusTarget.focus({ preventScroll: true });
      onInitialFocusApplied?.();
    });
  }, [environmentManaged, initialFocus, mode, onInitialFocusApplied]);

  const handleModeChange = (nextMode: ServerMode) => {
    setMode(nextMode);
    setConnectionStatus(null);
    setSaveStatus(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setConnectionStatus(null);
    try {
      await testRemoteApiConnection(serverUrl, accessToken);
      setConnectionStatus({ type: "success", text: "Connection succeeded." });
    } catch (err) {
      setConnectionStatus({
        type: "error",
        text: err instanceof Error ? err.message : "Connection failed",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    setSaveStatus(null);

    if (environmentManaged) {
      setRemoteApiConfig({ url: "", token: accessToken });
      setAccessToken(accessToken.trim());
      setSaveStatus({ type: "success", text: "Token saved. Reload Junban to use it." });
      return;
    }

    if (mode === "remote") {
      const normalizedUrl = normalizeApiBase(serverUrl);
      if (!normalizedUrl) {
        setSaveStatus({ type: "error", text: "Server URL is required." });
        return;
      }

      setRemoteApiConfig({ url: normalizedUrl, token: accessToken });
      setServerUrl(normalizedUrl);
      setAccessToken(accessToken.trim());
      setSaveStatus({ type: "success", text: "Saved. Reload Junban to use this server." });
      return;
    }

    setRemoteApiConfig({ url: "", token: "" });
    setServerUrl("");
    setAccessToken("");
    setSaveStatus({ type: "success", text: "Saved. Reload Junban to return to local data." });
  };

  const handleReload = () => {
    window.location.reload();
  };

  return (
    <section className="mb-8">
      <h2 className="text-lg font-semibold mb-3 text-on-surface">Server Connection</h2>
      <div className="space-y-4 max-w-xl">
        <p className="text-sm text-on-surface-muted">
          Use local data on this device, or point this frontend at an always-on Junban server on
          your LAN, Tailnet, or private HTTPS endpoint.
        </p>

        {environmentManaged ? (
          <div className="inline-flex rounded-lg border border-accent-action/30 bg-accent-action/10 px-3 py-1.5 text-sm font-medium text-accent-foreground">
            Environment-managed remote server
          </div>
        ) : (
          <SegmentedControl
            label="Server mode"
            options={[
              { value: "local" as const, label: "Local only" },
              { value: "remote" as const, label: "Remote server" },
            ]}
            value={mode}
            onChange={handleModeChange}
            optionRef={handleServerModeOptionRef}
          />
        )}

        {mode === "remote" ? (
          <div className="space-y-3 rounded-lg border border-border bg-surface-secondary p-4">
            <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-on-surface-secondary">
              <p className="font-medium text-warning">Remote mode shares one Junban backend.</p>
              <p>
                Every connected device uses the same data and server token. This is not per-user
                authorization, offline sync, or conflict resolution.
              </p>
              <p>
                The access token is stored in this browser's localStorage in plaintext. Avoid using
                remote mode on shared or untrusted devices.
              </p>
            </div>

            {showPlainHttpWarning && (
              <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-xs text-warning">
                Plain HTTP can expose task data and the access token on the network. Prefer
                Tailscale/Tailnet access, a private trusted LAN, or an HTTPS reverse proxy.
              </div>
            )}

            <label className="block">
              <span className="block text-sm font-medium text-on-surface-secondary mb-1">
                {environmentManaged ? "Server URL (managed by VITE_API_URL)" : "Server URL"}
              </span>
              <input
                type="url"
                aria-label={
                  environmentManaged ? "Server URL (managed by VITE_API_URL)" : "Server URL"
                }
                value={serverUrl}
                readOnly={environmentManaged}
                onChange={(e) => {
                  setServerUrl(e.target.value);
                  setConnectionStatus(null);
                  setSaveStatus(null);
                }}
                placeholder="http://192.168.1.20:4822 or http://junban.tailnet.ts.net:4822"
                className={`w-full px-3 py-2 text-sm border border-border rounded-lg text-on-surface ${
                  environmentManaged ? "bg-surface-tertiary cursor-not-allowed" : "bg-surface"
                }`}
              />
              {environmentManaged ? (
                <span className="block mt-1 text-xs text-on-surface-muted">
                  This source/client URL is fixed by Vite configuration. To return to local data,
                  remove VITE_API_URL and VITE_USE_BACKEND from `.env.local` (or the shell), restart
                  Vite, then reload Junban.
                </span>
              ) : (
                <span className="block mt-1 text-xs text-on-surface-muted">
                  `/api` is added automatically if you enter the server root.
                </span>
              )}
            </label>

            <label className="block">
              <span className="block text-sm font-medium text-on-surface-secondary mb-1">
                Access token
              </span>
              <input
                ref={accessTokenRef}
                type="password"
                aria-label="Access token"
                value={accessToken}
                onChange={(e) => {
                  setAccessToken(e.target.value);
                  setConnectionStatus(null);
                  setSaveStatus(null);
                }}
                autoComplete="off"
                placeholder="Required API_TOKEN from the server"
                className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-surface text-on-surface"
              />
              <span className="block mt-1 text-xs text-on-surface-muted">
                Required for protected standalone and development API access.
              </span>
            </label>

            {connectionStatus && (
              <p
                className={`text-xs ${
                  connectionStatus.type === "success" ? "text-success" : "text-error"
                }`}
              >
                {connectionStatus.text}
              </p>
            )}
          </div>
        ) : (
          <p className="text-xs text-on-surface-muted">
            Local mode uses this device's built-in storage. Saving local mode clears only this
            device's remote server setting.
          </p>
        )}

        {saveStatus && (
          <p className={`text-xs ${saveStatus.type === "success" ? "text-success" : "text-error"}`}>
            {saveStatus.text}
          </p>
        )}

        <div className="flex flex-wrap gap-3">
          {mode === "remote" && (
            <button
              onClick={handleTest}
              disabled={testing}
              className="px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-secondary disabled:opacity-50"
            >
              {testing ? "Testing..." : "Test Connection"}
            </button>
          )}
          <button
            onClick={handleSave}
            className="rounded-lg bg-on-surface px-4 py-2 text-sm text-surface transition-opacity hover:opacity-90"
          >
            {environmentManaged ? "Save Token" : "Save Connection"}
          </button>
          {saveStatus?.type === "success" && (
            <button
              onClick={handleReload}
              className="px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-secondary"
            >
              Reload Now
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function DataSection() {
  const [exporting, setExporting] = useState(false);
  const [importState, setImportState] = useState<"idle" | "previewing" | "importing" | "done">(
    "idle",
  );
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importResult, setImportResult] = useState<{ imported: number; errors: string[] } | null>(
    null,
  );
  const [importError, setImportError] = useState<string | null>(null);
  const { refreshTasks } = useTaskContext();
  const importMutationRef = useRef<{
    fingerprint: string;
    mutation: { idempotencyKey: string };
  } | null>(null);

  // Export filter state
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "completed">("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [projects, setProjects] = useState<Project[]>([]);

  useEffect(() => {
    if (showFilters) {
      api
        .listProjects()
        .then(setProjects)
        .catch((err: unknown) => console.error("[settings:data] Failed to load projects:", err));
    }
  }, [showFilters]);

  const handleExport = async (format: "json" | "csv" | "markdown") => {
    setExporting(true);
    try {
      const data = await api.exportAllData();

      // Apply filters
      let filteredTasks = data.tasks;
      if (statusFilter !== "all") {
        filteredTasks = filteredTasks.filter((t: Task) => t.status === statusFilter);
      }
      if (projectFilter !== "all") {
        if (projectFilter === "none") {
          filteredTasks = filteredTasks.filter((t: Task) => !t.projectId);
        } else {
          filteredTasks = filteredTasks.filter((t: Task) => t.projectId === projectFilter);
        }
      }

      const filteredData = { ...data, tasks: filteredTasks };

      let content: string;
      let filename: string;
      let mimeType: string;

      if (format === "json") {
        const exportData: ExportData = {
          ...filteredData,
          exportedAt: new Date().toISOString(),
          version: "1.0",
        };
        content = exportJSON(exportData);
        filename = `junban-export-${new Date().toISOString().split("T")[0]}.json`;
        mimeType = "application/json";
      } else if (format === "csv") {
        content = exportCSV(filteredTasks);
        filename = `junban-tasks-${new Date().toISOString().split("T")[0]}.csv`;
        mimeType = "text/csv";
      } else {
        content = exportMarkdown(filteredTasks);
        filename = `junban-tasks-${new Date().toISOString().split("T")[0]}.md`;
        mimeType = "text/markdown";
      }

      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportError(null);
    setImportResult(null);

    try {
      const content = await file.text();
      const preview = parseImport(content);

      if (preview.tasks.length === 0 && preview.warnings.length > 0) {
        setImportError(preview.warnings[0]);
        return;
      }

      setImportPreview(preview);
      importMutationRef.current = null;
      setImportState("previewing");
    } catch {
      setImportError("Failed to read file");
    }

    // Reset file input
    e.target.value = "";
  };

  const handleImport = async () => {
    if (!importPreview) return;

    setImportState("importing");
    const fingerprint = JSON.stringify(importPreview.tasks);
    if (!importMutationRef.current || importMutationRef.current.fingerprint !== fingerprint) {
      importMutationRef.current = {
        fingerprint,
        mutation: { idempotencyKey: generateOperationIdentity() },
      };
    }
    try {
      const result = await api.importTasks(importPreview.tasks, importMutationRef.current.mutation);
      importMutationRef.current = null;
      setImportResult(result);
      setImportState("done");
      await refreshTasks();
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "committed" in error &&
        (error as { committed?: unknown }).committed === false
      ) {
        importMutationRef.current = null;
      }
      setImportError("Failed to import tasks");
      setImportState("idle");
    }
  };

  const handleImportReset = () => {
    setImportState("idle");
    setImportPreview(null);
    setImportResult(null);
    setImportError(null);
    importMutationRef.current = null;
  };

  return (
    <section className="mb-8">
      <h2 className="text-lg font-semibold mb-3 text-on-surface">Data</h2>

      <div className="mb-4">
        <div className="flex items-center gap-2 mb-2">
          <h3 className="text-sm font-medium text-on-surface-secondary">Export</h3>
          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            aria-expanded={showFilters}
            aria-controls="settings-export-filters"
            className="flex items-center gap-1 rounded px-1 text-xs font-medium text-on-surface-secondary hover:bg-surface-tertiary hover:text-on-surface"
          >
            Filters
            {showFilters ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
        </div>

        {showFilters && (
          <div
            id="settings-export-filters"
            className="mb-3 p-3 border border-border rounded-lg bg-surface-secondary space-y-3 max-w-md"
          >
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm text-on-surface-secondary">Status</span>
              <SegmentedControl
                label="Status"
                options={[
                  { value: "all" as const, label: "All" },
                  { value: "pending" as const, label: "Pending" },
                  { value: "completed" as const, label: "Completed" },
                ]}
                value={statusFilter}
                onChange={setStatusFilter}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm text-on-surface-secondary">Project</span>
              <select
                aria-label="Project"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="px-3 py-1.5 text-sm border border-border rounded-lg bg-surface text-on-surface"
              >
                <option value="all">All projects</option>
                <option value="none">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="flex gap-3">
          <button
            onClick={() => handleExport("json")}
            disabled={exporting}
            className="px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-secondary disabled:opacity-50"
          >
            Export JSON
          </button>
          <button
            onClick={() => handleExport("csv")}
            disabled={exporting}
            className="px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-secondary disabled:opacity-50"
          >
            Export CSV
          </button>
          <button
            onClick={() => handleExport("markdown")}
            disabled={exporting}
            className="px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-secondary disabled:opacity-50"
          >
            Export Markdown
          </button>
        </div>
      </div>

      <div>
        <h3 className="text-sm font-medium mb-2 text-on-surface-secondary">Import</h3>

        {importState === "idle" && (
          <div>
            <label className="inline-block px-4 py-2 text-sm border border-border rounded-lg hover:bg-surface-secondary cursor-pointer">
              Choose File
              <input
                type="file"
                accept=".json,.txt,.md"
                onChange={handleFileSelect}
                className="hidden"
              />
            </label>
            <span className="ml-2 text-xs text-on-surface-muted">
              Supports Junban JSON, Todoist JSON, and Markdown/text
            </span>
            {importError && <p className="mt-2 text-xs text-error">{importError}</p>}
          </div>
        )}

        {importState === "previewing" && importPreview && (
          <div className="border border-border rounded-lg p-4 max-w-md">
            <p className="text-sm font-medium mb-2 text-on-surface">
              Import Preview
              <span className="font-normal text-on-surface-muted ml-2">
                ({importPreview.format})
              </span>
            </p>
            <div className="space-y-1 text-xs text-on-surface-secondary mb-3">
              <p>
                {importPreview.tasks.length} task{importPreview.tasks.length !== 1 ? "s" : ""}
              </p>
              {importPreview.projects.length > 0 && (
                <p>
                  {importPreview.projects.length} project
                  {importPreview.projects.length !== 1 ? "s" : ""}:{" "}
                  {importPreview.projects.join(", ")}
                </p>
              )}
              {importPreview.tags.length > 0 && (
                <p>
                  {importPreview.tags.length} tag{importPreview.tags.length !== 1 ? "s" : ""}:{" "}
                  {importPreview.tags.join(", ")}
                </p>
              )}
            </div>
            {importPreview.warnings.length > 0 && (
              <div className="mb-3">
                {importPreview.warnings.map((w, i) => (
                  <p key={i} className="text-xs text-warning">
                    {w}
                  </p>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <button
                onClick={handleImport}
                className="rounded-lg bg-on-surface px-4 py-1.5 text-sm text-surface transition-opacity hover:opacity-90"
              >
                Import
              </button>
              <button
                onClick={handleImportReset}
                className="px-4 py-1.5 text-sm border border-border rounded-lg hover:bg-surface-secondary"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {importState === "importing" && (
          <p className="text-sm text-on-surface-muted">Importing tasks...</p>
        )}

        {importState === "done" && importResult && (
          <div className="border border-success/30 rounded-lg p-4 max-w-md">
            <p className="text-sm text-success font-medium">
              Successfully imported {importResult.imported} task
              {importResult.imported !== 1 ? "s" : ""}
            </p>
            {importResult.errors.length > 0 && (
              <div className="mt-2">
                {importResult.errors.map((e, i) => (
                  <p key={i} className="text-xs text-error">
                    {e}
                  </p>
                ))}
              </div>
            )}
            <button
              onClick={handleImportReset}
              className="mt-2 text-xs font-medium text-on-surface-secondary underline hover:text-on-surface"
            >
              Import another file
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
