import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const tauriMock = vi.hoisted(() => ({ isTauri: false }));

const operationMocks = vi.hoisted(() => ({
  state: { phase: "idle" as string, identity: null as string | null, result: null, error: null },
  startRestore: vi.fn(),
  retryRestore: vi.fn(),
  dismissRestoreError: vi.fn(),
  canRetryRestore: vi.fn(() => false),
  canCancelRestore: vi.fn(() => true),
}));

const desktopRuntimeMock = vi.hoisted(() => ({
  authority: null as null | {
    protocol: 2;
    buildVersion: string;
    port: number;
    apiBase: string;
    apiToken: string;
    logLocation: string;
    hostedAccess: boolean;
    hostnames: string[];
    configGeneration: number;
    databaseLocation: string;
    tailscaleServeCommand: string;
    servedUrls: string[];
  },
  setHostedAccess: vi.fn(),
  rotateToken: vi.fn(),
  retryConfig: vi.fn(),
  getAutostart: vi.fn(),
  mutateAutostart: vi.fn(),
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => tauriMock.isTauri,
}));

vi.mock("lucide-react", () => ({
  ChevronDown: (props: any) => <svg data-testid="chevron-down" {...props} />,
  ChevronUp: (props: any) => <svg data-testid="chevron-up" {...props} />,
  Globe: (props: any) => <svg data-testid="globe" {...props} />,
  Copy: (props: any) => <svg data-testid="copy" {...props} />,
  Check: (props: any) => <svg data-testid="check" {...props} />,
  Eye: (props: any) => <svg data-testid="eye" {...props} />,
  EyeOff: (props: any) => <svg data-testid="eye-off" {...props} />,
  KeyRound: (props: any) => <svg data-testid="key-round" {...props} />,
  RotateCw: (props: any) => <svg data-testid="rotate-cw" {...props} />,
  Loader2: (props: any) => <svg data-testid="loader-2" {...props} />,
  ExternalLink: (props: any) => <svg data-testid="external-link" {...props} />,
  Terminal: (props: any) => <svg data-testid="terminal" {...props} />,
  CircleCheck: (props: any) => <svg data-testid="circle-check" {...props} />,
  CircleAlert: (props: any) => <svg data-testid="circle-alert" {...props} />,
  LifeBuoy: (props: any) => <svg data-testid="life-buoy" {...props} />,
}));

vi.mock("../../../src/ui/desktop-runtime-config.js", () => ({
  getDesktopRuntimeAuthorityConfig: () => desktopRuntimeMock.authority,
  getDesktopRuntimeConfig: () => null,
  setPackagedDesktopHostedAccess: (...args: any[]) => desktopRuntimeMock.setHostedAccess(...args),
  rotatePackagedDesktopApiToken: (...args: any[]) => desktopRuntimeMock.rotateToken(...args),
  retryPackagedDesktopRuntimeConfig: (...args: any[]) => desktopRuntimeMock.retryConfig(...args),
  getPackagedDesktopAutostartEnabled: (...args: any[]) => desktopRuntimeMock.getAutostart(...args),
  mutatePackagedDesktopAutostartEnabled: (...args: any[]) =>
    desktopRuntimeMock.mutateAutostart(...args),
}));

const mockGetStorageInfo = vi.fn();
const mockExportAllData = vi.fn();
const mockImportTasks = vi.fn();
const mockListProjects = vi.fn();

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getStorageInfo: (...args: any[]) => mockGetStorageInfo(...args),
    exportAllData: (...args: any[]) => mockExportAllData(...args),
    importTasks: (...args: any[]) => mockImportTasks(...args),
    listProjects: (...args: any[]) => mockListProjects(...args),
  },
}));

vi.mock("../../../src/ui/context/TaskContext.js", () => ({
  useTaskContext: () => ({
    refreshTasks: vi.fn(),
  }),
}));

vi.mock("../../../src/core/export.js", () => ({
  exportJSON: vi.fn().mockReturnValue("{}"),
  exportCSV: vi.fn().mockReturnValue(""),
  exportMarkdown: vi.fn().mockReturnValue(""),
}));

vi.mock("../../../src/core/import.js", () => ({
  parseImport: vi.fn().mockReturnValue({
    tasks: [],
    projects: [],
    tags: [],
    warnings: [],
    format: "junban-json",
  }),
}));

const mockExportCompleteBackup = vi.fn();

vi.mock("../../../src/ui/api/complete-backup.js", () => ({
  exportCompleteBackup: (...args: any[]) => mockExportCompleteBackup(...args),
}));

vi.mock("../../../src/ui/api/complete-backup-operation.js", () => ({
  useCompleteBackupRestoreState: () => operationMocks.state,
  startRestore: (...args: any[]) => operationMocks.startRestore(...args),
  retryRestore: (...args: any[]) => operationMocks.retryRestore(...args),
  dismissRestoreError: (...args: any[]) => operationMocks.dismissRestoreError(...args),
  canRetryRestore: () => operationMocks.canRetryRestore(),
  canCancelRestore: () => operationMocks.canCancelRestore(),
}));

vi.mock("../../../src/ui/hooks/useBeforeUnloadGuard.js", () => ({
  useBeforeUnloadGuard: vi.fn(),
}));

vi.mock("../../../src/storage/complete-backup.js", () => ({
  COMPLETE_BACKUP_MAX_UTF8_BYTES: 16 * 1024 * 1024,
}));

import { DataTab } from "../../../src/ui/views/settings/DataTab.js";

describe("DataTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    tauriMock.isTauri = false;
    desktopRuntimeMock.authority = null;
    desktopRuntimeMock.setHostedAccess.mockReset();
    desktopRuntimeMock.rotateToken.mockReset();
    desktopRuntimeMock.retryConfig.mockReset();
    desktopRuntimeMock.getAutostart.mockReset();
    desktopRuntimeMock.mutateAutostart.mockReset();
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite", path: "/data/junban.db" });
    mockExportAllData.mockResolvedValue({ tasks: [], projects: [], tags: [] });
    mockListProjects.mockResolvedValue([]);
    operationMocks.state = { phase: "idle", identity: null, result: null, error: null };
    operationMocks.canRetryRestore = vi.fn(() => false);
    operationMocks.canCancelRestore = vi.fn(() => true);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders storage info section", async () => {
    render(<DataTab />);
    await waitFor(() => {
      expect(screen.getByText("Storage")).toBeDefined();
    });
  });

  it("displays storage mode and path", async () => {
    render(<DataTab />);
    await waitFor(() => {
      expect(screen.getByText("SQLite")).toBeDefined();
    });
    expect(screen.getByText("/data/junban.db")).toBeDefined();
  });

  it("renders export buttons", async () => {
    render(<DataTab />);
    await waitFor(() => {
      expect(screen.getByText("Export JSON")).toBeDefined();
    });
    expect(screen.getByText("Export CSV")).toBeDefined();
    expect(screen.getByText("Export Markdown")).toBeDefined();
  });

  it("labels server mode and export filter controls with native state", async () => {
    const user = userEvent.setup();
    render(<DataTab />);

    expect(screen.getByRole("group", { name: "Server mode" })).toBeDefined();
    expect(screen.getByRole("radio", { name: "Local only" })).toBeChecked();

    await user.click(screen.getByRole("button", { name: "Filters" }));
    expect(screen.getByRole("group", { name: "Status" })).toBeDefined();
    expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Project" })).toBeDefined();
  });

  it("focuses Remote server for one-shot onboarding recovery without changing local mode", async () => {
    render(<DataTab initialFocus="server-connection" />);

    const remoteServer = screen.getByRole("radio", { name: "Remote server" });
    await waitFor(() => expect(remoteServer).toHaveFocus());
    expect(screen.getByRole("radio", { name: "Local only" })).toBeChecked();
    expect(remoteServer).not.toBeChecked();
  });

  it("focuses the already-visible access token for stored remote onboarding recovery", async () => {
    localStorage.setItem("junban.remoteApiUrl", "https://remote.example.com/api");

    render(<DataTab initialFocus="server-connection" />);

    await waitFor(() => expect(screen.getByLabelText("Access token")).toHaveFocus());
  });

  it("focuses the fixed local development token for onboarding recovery", async () => {
    tauriMock.isTauri = true;
    vi.stubEnv("VITE_TAURI_DEV", "true");

    render(<DataTab initialFocus="server-connection" />);

    await waitFor(() => expect(screen.getByLabelText("Local development API token")).toHaveFocus());
  });

  it("hides arbitrary Remote Server configuration and shows no Server Connection in a packaged Quick Capture renderer without authority", async () => {
    tauriMock.isTauri = true;

    render(<DataTab />);

    expect(screen.queryByText("Remote server")).toBeNull();
    expect(screen.queryByLabelText("Server URL")).toBeNull();
    expect(screen.queryByText("Hosted web access")).toBeNull();
  });

  it("shows token-only local backend credentials in Tauri dev", async () => {
    tauriMock.isTauri = true;
    vi.stubEnv("VITE_TAURI_DEV", "true");

    render(<DataTab />);

    expect(screen.queryByText("Remote server")).toBeNull();
    expect(screen.queryByLabelText("Server URL")).toBeNull();
    expect(screen.getByLabelText("Local development API token")).toBeDefined();
    expect(screen.getByText(/pinned to the repository's local Hono backend/)).toBeDefined();
  });

  it("shows an environment-managed remote URL as the effective read-only connection", async () => {
    vi.stubEnv("VITE_API_URL", "https://remote.example.com/");
    localStorage.setItem("junban.remoteApiUrl", "https://stale.example.com/api");

    render(<DataTab initialFocus="server-connection" />);

    const serverUrl = screen.getByLabelText("Server URL (managed by VITE_API_URL)");
    expect(serverUrl).toHaveValue("https://remote.example.com/api");
    expect(serverUrl).toHaveAttribute("readonly");
    expect(screen.getByText("Environment-managed remote server")).toBeDefined();
    expect(screen.queryByText("Local only")).toBeNull();
    expect(screen.getByText(/remove VITE_API_URL.*\.env\.local.*restart Vite/i)).toBeDefined();
    await waitFor(() => expect(screen.getByLabelText("Access token")).toHaveFocus());
    await screen.findByText("SQLite");
  });

  it("stores only the runtime token for an environment-managed remote URL", async () => {
    const user = userEvent.setup();
    vi.stubEnv("VITE_API_URL", "https://remote.example.com/api");

    render(<DataTab />);

    await user.type(screen.getByLabelText("Access token"), "runtime-secret");
    await user.click(screen.getByRole("button", { name: "Save Token" }));

    expect(localStorage.getItem("junban.remoteApiToken")).toBe("runtime-secret");
    expect(localStorage.getItem("junban.remoteApiUrl")).toBeNull();
    await screen.findByText("SQLite");
  });

  it("renders import section", async () => {
    render(<DataTab />);
    await waitFor(() => {
      expect(screen.getByText("Import")).toBeDefined();
    });
    expect(screen.getByText("Choose File")).toBeDefined();
  });

  it("shows markdown storage description", async () => {
    mockGetStorageInfo.mockResolvedValue({ mode: "markdown", path: "/data/tasks" });
    render(<DataTab />);
    await waitFor(() => {
      expect(screen.getByText("Markdown Files")).toBeDefined();
    });
  });

  it("shows loading state before storage info loads", () => {
    mockGetStorageInfo.mockReturnValue(new Promise(() => {})); // never resolves
    render(<DataTab />);
    expect(screen.getByText("Loading storage info...")).toBeDefined();
  });
});

describe("DataTab complete backup section", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    tauriMock.isTauri = false;
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite", path: "/data/junban.db" });
    mockExportAllData.mockResolvedValue({ tasks: [], projects: [], tags: [] });
    mockListProjects.mockResolvedValue([]);
    operationMocks.state = { phase: "idle", identity: null, result: null, error: null };
    operationMocks.canRetryRestore = vi.fn(() => false);
    operationMocks.canCancelRestore = vi.fn(() => true);
  });

  it("renders separate Task transfer and Complete backup section headings", async () => {
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByRole("heading", { name: "Task transfer" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Complete backup" })).toBeDefined();
  });

  it("labels the task transfer section as records-only and not a full backup", async () => {
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByText(/transfers task records only/i)).toBeDefined();
    expect(screen.getByText(/does not back up or restore all Junban data/i)).toBeDefined();
  });

  it("shows projection disclosures for exclusions and sensitivity", async () => {
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByText(/Excludes host API token/i)).toBeDefined();
    expect(screen.getByText(/Claimed reminders are normalized/i)).toBeDefined();
    expect(screen.getByText(/sensitive and may include task content/i)).toBeDefined();
    expect(screen.getByText(/enc:v2/i)).toBeDefined();
  });

  it("renders Download and Restore complete backup controls", async () => {
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByRole("button", { name: "Download complete backup" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Restore complete backup" })).toBeDefined();
  });

  it("downloads a .json artifact and revokes object URLs", async () => {
    const artifactJson = '{"format":"junban-complete-backup"}';
    mockExportCompleteBackup.mockResolvedValue(artifactJson);
    const revokeURL = vi.spyOn(URL, "revokeObjectURL");
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click");

    render(<DataTab />);
    await screen.findByText("SQLite");

    await fireEvent.click(screen.getByRole("button", { name: "Download complete backup" }));
    await waitFor(() => expect(mockExportCompleteBackup).toHaveBeenCalledTimes(1));
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeURL).toHaveBeenCalled();
  });

  it("shows a role=alert download error and never displays artifact content", async () => {
    mockExportCompleteBackup.mockRejectedValue(new Error("Server unavailable"));
    render(<DataTab />);
    await screen.findByText("SQLite");

    await fireEvent.click(screen.getByRole("button", { name: "Download complete backup" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Server unavailable");
  });

  it("refuses files exceeding the 16 MiB limit before reading", async () => {
    render(<DataTab />);
    await screen.findByText("SQLite");

    const file = new File(["x"], "big.json", { type: "application/json" });
    Object.defineProperty(file, "size", { value: 16 * 1024 * 1024 + 1 });

    const input = screen
      .getByRole("button", { name: "Restore complete backup" })
      .closest("div")!
      .querySelector('input[type="file"]')!;
    await fireEvent.change(input, { target: { files: [file] } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("exceeds the 16 MiB limit");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a confirmation dialog after file selection and starts restore with one identity", async () => {
    const artifactJson = '{"format":"junban-complete-backup","version":1}';
    render(<DataTab />);
    await screen.findByText("SQLite");

    const file = new File([artifactJson], "backup.json", { type: "application/json" });
    const input = screen
      .getByRole("button", { name: "Restore complete backup" })
      .closest("div")!
      .querySelector('input[type="file"]')!;
    await fireEvent.change(input, { target: { files: [file] } });

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeDefined();
    expect(dialog.textContent).toContain("backup.json");
    expect(dialog.textContent).toContain("applies the entire backup atomically");

    await fireEvent.click(screen.getByRole("button", { name: "Restore now" }));
    await waitFor(() => expect(operationMocks.startRestore).toHaveBeenCalledTimes(1));
    const [passedArtifact, passedIdentity] = operationMocks.startRestore.mock.calls[0];
    expect(passedArtifact).toBeInstanceOf(Uint8Array);
    expect(typeof passedIdentity).toBe("string");
    expect(passedIdentity).toMatch(/^junban-1\./);
  });

  it("shows role=alert error and Retry/Dismiss for a retryable restore error", async () => {
    operationMocks.state = {
      phase: "error",
      identity: "id-1",
      result: null,
      error: { message: "Network timeout", code: "INTERNAL_ERROR", retryable: true },
    };
    operationMocks.canRetryRestore = vi.fn(() => true);
    operationMocks.canCancelRestore = vi.fn(() => true);

    render(<DataTab />);
    await screen.findByText("SQLite");

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Network timeout");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeDefined();
  });

  it("shows persistence-pending with Retry save and no Dismiss", async () => {
    operationMocks.state = {
      phase: "persistence-pending",
      identity: "id-1",
      result: null,
      error: {
        message: "Could not save to disk",
        code: "POST_COMMIT_DURABILITY_FAILED",
        retryable: true,
      },
    };
    operationMocks.canRetryRestore = vi.fn(() => true);
    operationMocks.canCancelRestore = vi.fn(() => false);

    render(<DataTab />);
    await screen.findByText("SQLite");

    expect(screen.getByRole("alert").textContent).toContain("Could not save to disk");
    expect(screen.getByRole("button", { name: "Retry save" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("shows outcome-unknown with Retry and no Dismiss, disables restore and download", async () => {
    operationMocks.state = {
      phase: "outcome-unknown",
      identity: "id-1",
      result: null,
      error: {
        message: "The restore outcome could not be confirmed.",
        retryable: true,
      },
    };
    operationMocks.canRetryRestore = vi.fn(() => true);
    operationMocks.canCancelRestore = vi.fn(() => false);

    render(<DataTab />);
    await screen.findByText("SQLite");

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("outcome could not be confirmed");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(screen.getByRole("button", { name: "Restore complete backup" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download complete backup" })).toBeDisabled();
  });

  it("shows applied-remote-restart status after successful server restore", async () => {
    operationMocks.state = {
      phase: "applied-remote-restart",
      identity: "id-1",
      result: null,
      error: null,
    };

    render(<DataTab />);
    await screen.findByText("SQLite");

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Restart the Junban server");
  });

  it("sets aria-busy and disables restore while restoring", async () => {
    operationMocks.state = {
      phase: "restoring",
      identity: "id-1",
      result: null,
      error: null,
    };

    render(<DataTab />);
    await screen.findByText("SQLite");

    const restoreButton = screen.getByRole("button", { name: "Restore complete backup" });
    expect(restoreButton).toHaveAttribute("aria-busy", "true");
    expect(restoreButton).toBeDisabled();
  });

  it("preserves unresolved operation state across unmount and remount", async () => {
    operationMocks.state = {
      phase: "restoring",
      identity: "id-1",
      result: null,
      error: null,
    };

    const { unmount } = render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByRole("button", { name: "Restore complete backup" })).toBeDisabled();

    unmount();

    // Module-level state survives unmount — remount shows the same restoring state
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByRole("button", { name: "Restore complete backup" })).toBeDisabled();
  });

  it("one-shot focuses the restore control on complete-backup-restore initial focus", async () => {
    render(<DataTab initialFocus="complete-backup-restore" />);
    await screen.findByText("SQLite");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Restore complete backup" })).toHaveFocus(),
    );
  });
});

function makeAuthority(
  overrides: Partial<{
    hostedAccess: boolean;
    hostnames: string[];
    apiToken: string;
    port: number;
  }> = {},
) {
  const port = overrides.port ?? 4822;
  const hostnames = overrides.hostnames ?? [];
  return {
    protocol: 2 as const,
    buildVersion: "1.0.19",
    port,
    apiBase: `http://127.0.0.1:${port}/api`,
    apiToken: overrides.apiToken ?? "a".repeat(64),
    logLocation: "AppData/desktop-runtime/logs/sidecar.log",
    hostedAccess: overrides.hostedAccess ?? false,
    hostnames,
    configGeneration: 1,
    databaseLocation: "AppData/ASF Junban/server/junban.db",
    tailscaleServeCommand: `tailscale serve --bg http://127.0.0.1:${port}`,
    servedUrls: hostnames.map((h) => `https://${h}`),
  };
}

describe("DataTab hosted web access section (packaged desktop)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    tauriMock.isTauri = true;
    desktopRuntimeMock.getAutostart.mockResolvedValue(false);
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    desktopRuntimeMock.setHostedAccess.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.rotateToken.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.retryConfig.mockResolvedValue(makeAuthority());
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite", path: "/data/junban.db" });
    mockExportAllData.mockResolvedValue({ tasks: [], projects: [], tags: [] });
    mockListProjects.mockResolvedValue([]);
    operationMocks.state = { phase: "idle", identity: null, result: null, error: null };
    operationMocks.canRetryRestore = vi.fn(() => false);
    operationMocks.canCancelRestore = vi.fn(() => true);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the hosted web access section with server status, port, and shared-database note when authority is present", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByRole("heading", { name: "Hosted web access" })).toBeDefined();
    expect(screen.getByText("Local server running")).toBeDefined();
    expect(screen.getByText("AppData/ASF Junban/server/junban.db")).toBeDefined();
    expect(screen.getByText("4822")).toBeDefined();
    expect(
      screen.getByText(/Desktop and hosted web clients share this one database/i),
    ).toBeDefined();
  });

  it("never shows an absolute filesystem path, only the logical database location", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    render(<DataTab />);
    await screen.findByText("SQLite");
    const dbText = screen.getByText("AppData/ASF Junban/server/junban.db");
    // The logical location does not start with a path separator or drive letter.
    expect(dbText.textContent).not.toMatch(/^[/\\]/);
    expect(dbText.textContent).not.toMatch(/^[A-Z]:/);
  });

  it("does not render the hosted section when authority is absent (browser/source path)", async () => {
    tauriMock.isTauri = false;
    desktopRuntimeMock.authority = null;
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.queryByRole("heading", { name: "Hosted web access" })).toBeNull();
  });

  it("shows hosted access off by default with no served URLs", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByRole("checkbox", { name: "Enable hosted web access" })).not.toBeChecked();
    // Tailscale guidance explains hosting is off, not that URLs will appear.
    expect(screen.getByText(/Hosted access is off/i)).toBeDefined();
  });

  it("shows served URLs when hosting is already enabled with hostnames", async () => {
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByRole("checkbox", { name: "Enable hosted web access" })).toBeChecked();
    expect(screen.getByText("https://junban.tailnet.ts.net")).toBeDefined();
  });

  it("focuses the hosted toggle on server-connection initial focus", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    render(<DataTab initialFocus="server-connection" />);
    await screen.findByText("SQLite");
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Enable hosted web access" })).toHaveFocus(),
    );
  });

  it("shows inline role=alert guidance when enabling without a hostname and blocks Apply", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Enter at least one hostname");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("enables Apply when draft differs from current config", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    const toggle = screen.getByRole("checkbox", { name: "Enable hosted web access" });
    await user.click(toggle);
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
  });

  it("applies hosted access and updates displayed config without reload", async () => {
    const initial = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.authority = initial;
    const updated = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    desktopRuntimeMock.setHostedAccess.mockResolvedValue(updated);
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledWith(true, [
        "junban.tailnet.ts.net",
      ]),
    );
    // The served URL now appears without reload.
    await waitFor(() => expect(screen.getByText("https://junban.tailnet.ts.net")).toBeDefined());
    await waitFor(() => expect(screen.getByText(/Settings applied/)).toBeDefined());
  });

  it("disables controls and shows pending status while applying, blocking repeat activation", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    let resolveApply!: (value: unknown) => void;
    desktopRuntimeMock.setHostedAccess.mockReturnValue(
      new Promise((resolve) => {
        resolveApply = resolve;
      }),
    );
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    const applyButton = screen.getByRole("button", { name: "Apply" });
    await user.click(applyButton);

    await waitFor(() => expect(applyButton).toBeDisabled());
    expect(screen.getByRole("checkbox", { name: "Enable hosted web access" })).toBeDisabled();
    expect(screen.getByText(/Applying changes/i)).toBeDefined();

    // Repeat activation is blocked — a second click does not create another call.
    await fireEvent.click(applyButton);
    expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledTimes(1);

    resolveApply(makeAuthority({ hostedAccess: true, hostnames: ["junban.tailnet.ts.net"] }));
    await waitFor(() => expect(screen.getByText(/Settings applied/)).toBeDefined());
  });

  it("preserves drafts and exposes retryable inline alert on apply failure", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.setHostedAccess.mockRejectedValue(new Error("Restart failed"));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    const toggle = screen.getByRole("checkbox", { name: "Enable hosted web access" });
    await user.click(toggle);
    const hostnameInput = screen.getByLabelText("Tailnet or MagicDNS hostname");
    await user.type(hostnameInput, "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not apply");
    // The message truthfully distinguishes retained unapplied drafts from the
    // reconciled live authority rather than claiming the display reflects state.
    expect(alert.textContent).toContain("retained");
    expect(alert.textContent).toContain("reconciled");
    expect(alert.textContent).not.toContain("displayed configuration reflects");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    // Drafts preserved: toggle still checked, hostname still entered.
    expect(toggle).toBeChecked();
    expect(hostnameInput).toHaveValue("junban.tailnet.ts.net");
  });

  it("shows the exact tailscale serve command and a copy button", async () => {
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
      port: 4822,
    });
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByText("tailscale serve --bg http://127.0.0.1:4822")).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy Tailscale Serve command" })).toBeDefined();
  });

  it("explains Junban does not install or configure Tailscale", async () => {
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByText(/does not install, log in to, or configure Tailscale/i)).toBeDefined();
  });

  it("explains hosted access stops on explicit quit", async () => {
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByText(/stops when you explicitly quit/i)).toBeDefined();
  });

  it("copies the tailscale serve command with role=status success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");

    await fireEvent.click(screen.getByRole("button", { name: "Copy Tailscale Serve command" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("tailscale serve --bg http://127.0.0.1:4822"),
    );
    expect(screen.getByRole("status")).toBeDefined();
  });

  it("copies a served URL with role=status success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");

    await fireEvent.click(
      screen.getByRole("button", { name: "Copy https://junban.tailnet.ts.net" }),
    );
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://junban.tailnet.ts.net"));
    expect(screen.getByRole("status")).toBeDefined();
  });

  it("shows role=alert on clipboard copy failure", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");

    await fireEvent.click(screen.getByRole("button", { name: "Copy Tailscale Serve command" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
  });

  it("recovers and reports applied when the restart rejects post-write (UDS-UI-001)", async () => {
    const initial = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.authority = initial;
    // Mutation rejects after the config is already written.
    desktopRuntimeMock.setHostedAccess.mockRejectedValue(
      new Error("DESKTOP_SIDECAR_STARTUP_FAILED"),
    );
    // Recovery confirms the desired config is live.
    desktopRuntimeMock.retryConfig.mockResolvedValue(
      makeAuthority({ hostedAccess: true, hostnames: ["junban.tailnet.ts.net"] }),
    );
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    // Recovery is attempted (not a re-run of the mutation).
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/were applied during the server restart/i)).toBeDefined(),
    );
    await waitFor(() => expect(screen.getByText("https://junban.tailnet.ts.net")).toBeDefined());
  });

  it("enters unknown state and offers recovery when recovery also fails (UDS-UI-001)", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.setHostedAccess.mockRejectedValue(new Error("Restart failed"));
    desktopRuntimeMock.retryConfig.mockRejectedValue(new Error("recovery failed"));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByText(/Could not confirm whether the hosted access settings/i),
      ).toBeDefined(),
    );
    expect(screen.getByRole("button", { name: /Recover configuration/i })).toBeDefined();
    // Apply is blocked in the unknown state.
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("reports desired config live when unknown-state recovery matches retained drafts (UDS-UI-001)", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.setHostedAccess.mockRejectedValue(new Error("Restart failed"));
    // First recovery (during apply) fails → unknown. Second recovery (explicit)
    // confirms the desired config is live.
    desktopRuntimeMock.retryConfig
      .mockRejectedValueOnce(new Error("recovery failed"))
      .mockResolvedValue(
        makeAuthority({ hostedAccess: true, hostnames: ["junban.tailnet.ts.net"] }),
      );
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    const toggle = screen.getByRole("checkbox", { name: "Enable hosted web access" });
    await user.click(toggle);
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    // Enter unknown state, then recover explicitly — never re-running the mutation.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Recover configuration/i })).toBeDefined(),
    );
    await user.click(screen.getByRole("button", { name: /Recover configuration/i }));
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(2));
    expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledTimes(1);
    // Desired config is live: drafts reset to recovered values and reported applied.
    await waitFor(() =>
      expect(screen.getByText(/were applied during the server restart/i)).toBeDefined(),
    );
    expect(toggle).toBeChecked();
    expect(screen.getByLabelText("Tailnet or MagicDNS hostname")).toHaveValue(
      "junban.tailnet.ts.net",
    );
    await waitFor(() => expect(screen.getByText("https://junban.tailnet.ts.net")).toBeDefined());
  });

  it("retains drafts and reports current authority recovered when unknown-state recovery differs from drafts (UDS-UI-001)", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.setHostedAccess.mockRejectedValue(new Error("Restart failed"));
    // First recovery (during apply) fails → unknown. Second recovery (explicit)
    // confirms the desired config is NOT live (hosting still off, no hostnames).
    desktopRuntimeMock.retryConfig
      .mockRejectedValueOnce(new Error("recovery failed"))
      .mockResolvedValue(makeAuthority({ hostedAccess: false, hostnames: [] }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    const toggle = screen.getByRole("checkbox", { name: "Enable hosted web access" });
    await user.click(toggle);
    const hostnameInput = screen.getByLabelText("Tailnet or MagicDNS hostname");
    await user.type(hostnameInput, "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Recover configuration/i })).toBeDefined(),
    );
    await user.click(screen.getByRole("button", { name: /Recover configuration/i }));
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(2));
    expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledTimes(1);
    // Drafts are NOT discarded: the toggle stays checked and the hostname retained.
    expect(toggle).toBeChecked();
    expect(hostnameInput).toHaveValue("junban.tailnet.ts.net");
    // Current authority recovered / request still unapplied is reported truthfully.
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Recovery confirmed");
    expect(alert.textContent).toContain("retained");
    expect(alert.textContent).toContain("reconciled");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });

  it("recognizes unsorted hostname draft as live after recovery (UDS-UI-001)", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.setHostedAccess.mockRejectedValue(new Error("Restart failed"));
    // Recovery returns the native-normalized (sorted) hostnames.
    desktopRuntimeMock.retryConfig.mockResolvedValue(
      makeAuthority({ hostedAccess: true, hostnames: ["alpha.ts.net", "zeta.ts.net"] }),
    );
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    // Enter hostnames in unsorted order — the draft canonicalizes before dispatch.
    await user.type(
      screen.getByLabelText("Tailnet or MagicDNS hostname"),
      "zeta.ts.net, alpha.ts.net",
    );
    await user.click(screen.getByRole("button", { name: "Apply" }));

    // The dispatch sends canonicalized (sorted) hostnames.
    await waitFor(() =>
      expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledWith(true, [
        "alpha.ts.net",
        "zeta.ts.net",
      ]),
    );
    // Recovery is attempted (not a re-run of the mutation).
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    // The sorted recovery is recognized as live — not falsely unapplied.
    await waitFor(() =>
      expect(screen.getByText(/were applied during the server restart/i)).toBeDefined(),
    );
    expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledTimes(1);
  });

  it("recognizes duplicate hostname draft as live after recovery (UDS-UI-001)", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.setHostedAccess.mockRejectedValue(new Error("Restart failed"));
    // Recovery returns the native-normalized (deduped) hostnames.
    desktopRuntimeMock.retryConfig.mockResolvedValue(
      makeAuthority({ hostedAccess: true, hostnames: ["alpha.ts.net"] }),
    );
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    // Enter a duplicate hostname — the draft deduplicates before dispatch.
    await user.type(
      screen.getByLabelText("Tailnet or MagicDNS hostname"),
      "alpha.ts.net, alpha.ts.net",
    );
    await user.click(screen.getByRole("button", { name: "Apply" }));

    // The dispatch sends canonicalized (deduped) hostnames.
    await waitFor(() =>
      expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledWith(true, ["alpha.ts.net"]),
    );
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    // The deduped recovery is recognized as live — not falsely unapplied.
    await waitFor(() =>
      expect(screen.getByText(/were applied during the server restart/i)).toBeDefined(),
    );
    expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledTimes(1);
  });

  it("rejects non-ASCII hostname tokens before normalization and blocks dispatch (UDS-UI-001-R2)", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    // Kelvin sign (U+212A) — must NOT be Unicode-folded to ASCII 'k'.
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "\u212A.example.ts.net");

    // Inline role=alert guidance is shown.
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("ASCII");
    // Apply is disabled.
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();

    // No dispatch occurs with the non-ASCII token.
    await fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(desktopRuntimeMock.setHostedAccess).not.toHaveBeenCalled();
  });

  it("does not present Tailscale command or served URLs as live when hosted access is off (UDS-UI-004)", async () => {
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: false,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");
    // Retained hostnames are called inactive.
    expect(
      screen.getByText(/Hosted access is off\. Retained hostname settings are inactive/i),
    ).toBeDefined();
    // No copyable command or served URL CTA is presented as live.
    expect(screen.queryByRole("button", { name: "Copy Tailscale Serve command" })).toBeNull();
    expect(screen.queryByText("https://junban.tailnet.ts.net")).toBeNull();
  });

  it("does not instruct the user to run Tailscale Serve when hosted access is off without hostnames (UDS-UI-004)", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByText(/Enable and apply hosted access with a hostname/i)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Copy Tailscale Serve command" })).toBeNull();
  });
});

describe("DataTab token controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    tauriMock.isTauri = true;
    desktopRuntimeMock.getAutostart.mockResolvedValue(false);
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    desktopRuntimeMock.setHostedAccess.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.rotateToken.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.retryConfig.mockResolvedValue(makeAuthority());
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite", path: "/data/junban.db" });
    mockExportAllData.mockResolvedValue({ tasks: [], projects: [], tags: [] });
    mockListProjects.mockResolvedValue([]);
    operationMocks.state = { phase: "idle", identity: null, result: null, error: null };
    operationMocks.canRetryRestore = vi.fn(() => false);
    operationMocks.canCancelRestore = vi.fn(() => true);
  });

  afterEach(() => {
    cleanup();
  });

  it("masks the token by default", async () => {
    desktopRuntimeMock.authority = makeAuthority({ apiToken: "abcdef0123456789".repeat(4) });
    render(<DataTab />);
    await screen.findByText("SQLite");
    const tokenInput = screen.getByLabelText("API token");
    expect(tokenInput).toHaveAttribute("type", "password");
  });

  it("reveals and hides the token with accessible controls", async () => {
    desktopRuntimeMock.authority = makeAuthority({ apiToken: "abcdef0123456789".repeat(4) });
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    const tokenInput = screen.getByLabelText("API token");
    const revealBtn = screen.getByRole("button", { name: "Reveal token" });
    await user.click(revealBtn);
    expect(tokenInput).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide token" })).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Hide token" }));
    expect(tokenInput).toHaveAttribute("type", "password");
  });

  it("copies the token to clipboard", async () => {
    const token = "abcdef0123456789".repeat(4);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    desktopRuntimeMock.authority = makeAuthority({ apiToken: token });
    render(<DataTab />);
    await screen.findByText("SQLite");

    await fireEvent.click(screen.getByRole("button", { name: "Copy API token" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(token));
    expect(screen.getByRole("status")).toBeDefined();
  });

  it("shows a two-step rotation confirmation dialog (not window.confirm)", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    desktopRuntimeMock.authority = makeAuthority();
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    expect(confirmSpy).not.toHaveBeenCalled();
    const dialog = screen.getByRole("group", { name: "Confirm token rotation" });
    expect(dialog).toBeDefined();
    expect(dialog.textContent).toContain("disconnects all remote clients");
  });

  it("cancels rotation from the confirmation dialog", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Confirm token rotation" })).toBeNull();
    expect(desktopRuntimeMock.rotateToken).not.toHaveBeenCalled();
  });

  it("awaits single-flight rotation and updates the token only from returned config", async () => {
    const oldToken = "a".repeat(64);
    const newToken = "b".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    const updated = makeAuthority({ apiToken: newToken });
    desktopRuntimeMock.rotateToken.mockResolvedValue(updated);
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    await waitFor(() => expect(desktopRuntimeMock.rotateToken).toHaveBeenCalledTimes(1));
    // Token updated from the returned config, not fabricated.
    await waitFor(() => expect(screen.getByLabelText("API token")).toHaveValue(newToken));
    expect(screen.getByText(/Token rotated successfully/i)).toBeDefined();
  });

  it("shows pending status while rotating and blocks repeat activation", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    let resolveRotation!: (value: unknown) => void;
    desktopRuntimeMock.rotateToken.mockReturnValue(
      new Promise((resolve) => {
        resolveRotation = resolve;
      }),
    );
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    const confirmBtn = screen.getByRole("button", { name: "Confirm rotation" });
    await user.click(confirmBtn);

    await waitFor(() => expect(screen.getByText(/Rotating token/i)).toBeDefined());
    // Repeat activation blocked — Rotate token button is not present during rotating phase.
    expect(screen.queryByRole("button", { name: "Rotate token" })).toBeNull();

    resolveRotation(makeAuthority({ apiToken: "c".repeat(64) }));
    await waitFor(() => expect(screen.getByText(/Token rotated successfully/i)).toBeDefined());
  });

  it("recovers authority and reports previous token active when rotation fails pre-write", async () => {
    const oldToken = "a".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    // Recovery confirms the old token is still active.
    desktopRuntimeMock.retryConfig.mockResolvedValue(makeAuthority({ apiToken: oldToken }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    // Recovery is attempted without generating another token.
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("did not apply");
    expect(alert.textContent).toContain("previous token is still active");
    // Old token preserved.
    expect(screen.getByLabelText("API token")).toHaveValue(oldToken);
    expect(screen.getByRole("button", { name: /Retry rotation/i })).toBeDefined();
  });

  it("does not log or persist the token to localStorage", async () => {
    const token = "abcdef0123456789".repeat(4);
    const consoleSpy = vi.spyOn(console, "log");
    desktopRuntimeMock.authority = makeAuthority({ apiToken: token });
    render(<DataTab />);
    await screen.findByText("SQLite");

    // The token is never in localStorage.
    expect(localStorage.getItem("junban.remoteApiToken")).toBeNull();
    // Console.log is not called with the token.
    for (const call of consoleSpy.mock.calls) {
      const args = call.join(" ");
      expect(args).not.toContain(token);
    }
    consoleSpy.mockRestore();
  });

  it("does not expose the token in accessible status or error text", async () => {
    const token = "abcdef0123456789".repeat(4);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: token });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("fail"));
    // Recovery confirms the same token so the error path renders.
    desktopRuntimeMock.retryConfig.mockResolvedValue(makeAuthority({ apiToken: token }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));
    await screen.findByRole("alert");

    // No status or alert text contains the token.
    const statuses = screen.queryAllByRole("status");
    const alerts = screen.queryAllByRole("alert");
    for (const el of [...statuses, ...alerts]) {
      expect(el.textContent).not.toContain(token);
    }
  });

  it("recovers and reports token rotated when the restart rejects post-write (UDS-UI-001)", async () => {
    const oldToken = "a".repeat(64);
    const newToken = "b".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    // Recovery confirms the new token is active (post-write rotation).
    desktopRuntimeMock.retryConfig.mockResolvedValue(makeAuthority({ apiToken: newToken }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/Token was rotated during the server restart/i)).toBeDefined(),
    );
    await waitFor(() => expect(screen.getByLabelText("API token")).toHaveValue(newToken));
  });

  it("treats a nominal rotation returning the same token as not applied, not success (UDS-UI-001)", async () => {
    const token = "a".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: token });
    // Rotation resolves but returns the same token — not a change.
    desktopRuntimeMock.rotateToken.mockResolvedValue(makeAuthority({ apiToken: token }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    await waitFor(() => expect(desktopRuntimeMock.rotateToken).toHaveBeenCalledTimes(1));
    // Same token → reported as not applied (error), never as success.
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("did not apply");
    expect(alert.textContent).toContain("not changed");
    expect(screen.queryByText(/Token rotated successfully|Token rotation completed/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Retry rotation/i })).toBeDefined();
    // Token value is unchanged.
    expect(screen.getByLabelText("API token")).toHaveValue(token);
  });

  it("enters unknown state when token rotation recovery also fails (UDS-UI-001)", async () => {
    const oldToken = "a".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    desktopRuntimeMock.retryConfig.mockRejectedValue(new Error("recovery failed"));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/Could not confirm whether the token was rotated/i)).toBeDefined(),
    );
    // No token is revealed in the unknown message.
    const alerts = screen.queryAllByRole("alert");
    for (const el of alerts) {
      expect(el.textContent).not.toContain(oldToken);
    }
  });

  it("masks revealed token and disables reveal and copy when rotation recovery fails (UDS-UI-001)", async () => {
    const oldToken = "a".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    desktopRuntimeMock.retryConfig.mockRejectedValue(new Error("recovery failed"));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    // Reveal the token before rotation.
    await user.click(screen.getByRole("button", { name: "Reveal token" }));
    expect(screen.getByLabelText("API token")).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/Could not confirm whether the token was rotated/i)).toBeDefined(),
    );
    // Token is immediately masked.
    expect(screen.getByLabelText("API token")).toHaveAttribute("type", "password");
    // Reveal and copy are disabled.
    expect(screen.getByRole("button", { name: "Reveal token" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Copy API token" })).toBeDisabled();
    // No token in alert/status.
    const alerts = screen.queryAllByRole("alert");
    for (const el of alerts) {
      expect(el.textContent).not.toContain(oldToken);
    }
  });

  it("recovers changed token from unknown without rotating (UDS-UI-001)", async () => {
    const oldToken = "a".repeat(64);
    const newToken = "b".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    // First recovery (during rotation) fails → unknown.
    // Second recovery (explicit status recovery) confirms the token was rotated.
    desktopRuntimeMock.retryConfig
      .mockRejectedValueOnce(new Error("recovery failed"))
      .mockResolvedValue(makeAuthority({ apiToken: newToken }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    // Enter unknown state.
    await waitFor(() =>
      expect(screen.getByText(/Could not confirm whether the token was rotated/i)).toBeDefined(),
    );

    // Recover token status — calls retry, not rotate.
    await user.click(screen.getByRole("button", { name: /Recover token status/i }));
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(2));
    expect(desktopRuntimeMock.rotateToken).toHaveBeenCalledTimes(1);

    // Changed token → success.
    await waitFor(() =>
      expect(screen.getByText(/Token was rotated during the server restart/i)).toBeDefined(),
    );
    await waitFor(() => expect(screen.getByLabelText("API token")).toHaveValue(newToken));
    // Focus is preserved through unknown -> recovery -> settlement.
    await waitFor(() => expect(screen.getByRole("button", { name: "Dismiss" })).toHaveFocus());
  });

  it("recovers changed token from unknown using retained pre-rotation token after intervening authority update (UDS-UI-001-R1)", async () => {
    const oldToken = "a".repeat(64);
    const newToken = "b".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({
      apiToken: oldToken,
      hostedAccess: false,
      hostnames: [],
    });
    // Rotation fails, first recovery fails → unknown.
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    desktopRuntimeMock.retryConfig
      .mockRejectedValueOnce(new Error("recovery failed"))
      // Second recovery (explicit status recovery) confirms the new token.
      .mockResolvedValue(
        makeAuthority({
          apiToken: newToken,
          hostedAccess: true,
          hostnames: ["junban.tailnet.ts.net"],
        }),
      );
    // Intervening hosted-access apply returns the new token — the rotation
    // succeeded on the native side but the response was lost. HostedAccessForm
    // updates the shared parent authority while token status is unknown.
    desktopRuntimeMock.setHostedAccess.mockResolvedValue(
      makeAuthority({
        apiToken: newToken,
        hostedAccess: true,
        hostnames: ["junban.tailnet.ts.net"],
      }),
    );
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    // Start token rotation → enters unknown.
    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));
    await waitFor(() =>
      expect(screen.getByText(/Could not confirm whether the token was rotated/i)).toBeDefined(),
    );

    // Intervening hosted-access authority update contains the new token.
    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(desktopRuntimeMock.setHostedAccess).toHaveBeenCalledTimes(1));

    // Recover token status — must compare against the retained pre-rotation
    // token (oldToken), not the current authority.apiToken (newToken).
    await user.click(screen.getByRole("button", { name: /Recover token status/i }));
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(2));
    expect(desktopRuntimeMock.rotateToken).toHaveBeenCalledTimes(1);

    // The recovered new token differs from the original → success, never
    // duplicate rotation (no Retry rotation button).
    await waitFor(() =>
      expect(screen.getByText(/Token was rotated during the server restart/i)).toBeDefined(),
    );
    await waitFor(() => expect(screen.getByLabelText("API token")).toHaveValue(newToken));
    expect(screen.queryByRole("button", { name: /Retry rotation/i })).toBeNull();
  });

  it("confirms token unchanged from unknown recovery as not applied (UDS-UI-001)", async () => {
    const token = "a".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: token });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    // First recovery fails → unknown. Second recovery confirms same token.
    desktopRuntimeMock.retryConfig
      .mockRejectedValueOnce(new Error("recovery failed"))
      .mockResolvedValue(makeAuthority({ apiToken: token }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    await waitFor(() =>
      expect(screen.getByText(/Could not confirm whether the token was rotated/i)).toBeDefined(),
    );

    await user.click(screen.getByRole("button", { name: /Recover token status/i }));
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(2));

    // Same token → not applied (error), not success.
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("did not apply");
    expect(alert.textContent).toContain("previous token is still active");
    expect(screen.queryByText(/Token rotated successfully|Token was rotated/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Retry rotation/i })).toBeDefined();
    expect(screen.getByLabelText("API token")).toHaveValue(token);
    // Focus is preserved through unknown -> recovery -> settlement.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Retry rotation/i })).toHaveFocus(),
    );
  });

  it("remains unknown when token status recovery also fails (UDS-UI-001)", async () => {
    const oldToken = "a".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    desktopRuntimeMock.rotateToken.mockRejectedValue(new Error("Restart failed"));
    // All recovery attempts fail.
    desktopRuntimeMock.retryConfig.mockRejectedValue(new Error("recovery failed"));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));

    await waitFor(() =>
      expect(screen.getByText(/Could not confirm whether the token was rotated/i)).toBeDefined(),
    );

    await user.click(screen.getByRole("button", { name: /Recover token status/i }));
    await waitFor(() => expect(desktopRuntimeMock.retryConfig).toHaveBeenCalledTimes(2));

    // Still unknown.
    await waitFor(() =>
      expect(screen.getByText(/Could not confirm whether the token was rotated/i)).toBeDefined(),
    );
    expect(screen.getByRole("button", { name: /Recover token status/i })).toBeDefined();
    // Token remains masked and reveal/copy disabled.
    expect(screen.getByLabelText("API token")).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Reveal token" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Copy API token" })).toBeDisabled();
  });

  it("focuses Confirm when the rotation confirmation opens (UDS-UI-002)", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Confirm rotation" })).toHaveFocus(),
    );
  });

  it("restores focus to Rotate token on cancel (UDS-UI-002)", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Confirm rotation" })).toHaveFocus(),
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rotate token" })).toHaveFocus());
  });

  it("restores focus to Rotate token after dismissing success (UDS-UI-002)", async () => {
    const oldToken = "a".repeat(64);
    const newToken = "b".repeat(64);
    desktopRuntimeMock.authority = makeAuthority({ apiToken: oldToken });
    desktopRuntimeMock.rotateToken.mockResolvedValue(makeAuthority({ apiToken: newToken }));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("button", { name: "Rotate token" }));
    await user.click(screen.getByRole("button", { name: "Confirm rotation" }));
    await waitFor(() => expect(screen.getByText(/Token rotated successfully/i)).toBeDefined());
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rotate token" })).toHaveFocus());
  });
});

describe("DataTab autostart toggle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    tauriMock.isTauri = true;
    desktopRuntimeMock.getAutostart.mockResolvedValue(false);
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    desktopRuntimeMock.setHostedAccess.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.rotateToken.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.retryConfig.mockResolvedValue(makeAuthority());
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite", path: "/data/junban.db" });
    mockExportAllData.mockResolvedValue({ tasks: [], projects: [], tags: [] });
    mockListProjects.mockResolvedValue([]);
    operationMocks.state = { phase: "idle", identity: null, result: null, error: null };
    operationMocks.canRetryRestore = vi.fn(() => false);
    operationMocks.canCancelRestore = vi.fn(() => true);
  });

  afterEach(() => {
    cleanup();
  });

  it("shows a layout-stable loading skeleton while checking autostart status", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    desktopRuntimeMock.getAutostart.mockReturnValue(new Promise(() => {}));
    render(<DataTab />);
    await screen.findByText("SQLite");
    expect(screen.getByText("Checking system setting…")).toBeDefined();
  });

  it("loads and displays the autostart toggle reflecting OS state", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    desktopRuntimeMock.getAutostart.mockResolvedValue(false);
    render(<DataTab />);
    await screen.findByText("SQLite");
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).not.toBeChecked(),
    );
  });

  it("awaits actual returned OS state on toggle", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    desktopRuntimeMock.getAutostart.mockResolvedValueOnce(false).mockResolvedValue(true);
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).not.toBeChecked(),
    );
    await user.click(screen.getByRole("checkbox", { name: "Launch Junban at login" }));
    await waitFor(() => expect(desktopRuntimeMock.mutateAutostart).toHaveBeenCalledWith(true));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeChecked(),
    );
  });

  it("reconciles actual OS state when mutation rejects, without showing stale state", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    desktopRuntimeMock.getAutostart.mockResolvedValue(true);
    desktopRuntimeMock.mutateAutostart.mockRejectedValue(new Error("OS error"));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeChecked(),
    );
    await user.click(screen.getByRole("checkbox", { name: "Launch Junban at login" }));
    // Mutation was attempted then status is reconciled.
    await waitFor(() => expect(desktopRuntimeMock.mutateAutostart).toHaveBeenCalledWith(false));
    await waitFor(() => expect(desktopRuntimeMock.getAutostart).toHaveBeenCalledTimes(2));
    // Actual state reflected, not the requested (stale) state.
    expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeChecked();
    // The OS read returned a state different from the requested change — a
    // visible role=alert surfaces that the change did not take effect.
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("did not take effect");
  });

  it("shows unknown state and status-only retry when verification fails after mutation", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    desktopRuntimeMock.getAutostart
      .mockResolvedValueOnce(false)
      .mockRejectedValue(new Error("read failed"));
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).not.toBeChecked(),
    );
    await user.click(screen.getByRole("checkbox", { name: "Launch Junban at login" }));
    await waitFor(() => expect(desktopRuntimeMock.mutateAutostart).toHaveBeenCalledWith(true));
    // Verification failed → unknown state.
    await waitFor(() =>
      expect(screen.getByText(/Could not confirm the login-start status/i)).toBeDefined(),
    );
    // The unknown state tells users to retry the OS status check, not to use
    // desktop-server recovery (autostart is an OS setting, not a server config).
    const unknownText = screen.getByText(/Could not confirm the login-start status/i).textContent;
    expect(unknownText).not.toContain("desktop server recovery");
    expect(unknownText).toContain("Retry");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    // No toggle is shown in unknown state.
    expect(screen.queryByRole("checkbox", { name: "Launch Junban at login" })).toBeNull();
  });

  it("surfaces a role=alert and reflects actual state when a successful mutation does not take effect", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    // Initial: enabled. User disables. Mutation succeeds but the OS read still
    // reports enabled (the requested change did not take effect).
    desktopRuntimeMock.getAutostart.mockResolvedValue(true);
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeChecked(),
    );
    await user.click(screen.getByRole("checkbox", { name: "Launch Junban at login" }));
    await waitFor(() => expect(desktopRuntimeMock.mutateAutostart).toHaveBeenCalledWith(false));
    // Actual (enabled) state is displayed, not the requested (stale) state.
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeChecked(),
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("did not take effect");
  });

  it("reports reconciled success, not error, when a rejected mutation is already in the desired state", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    // Initial: disabled. User enables. Mutation rejects, but the OS read shows
    // the desired (enabled) state — truthfully report success/reconciled.
    desktopRuntimeMock.getAutostart.mockResolvedValueOnce(false).mockResolvedValue(true);
    desktopRuntimeMock.mutateAutostart.mockRejectedValue(new Error("OS error"));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).not.toBeChecked(),
    );
    await user.click(screen.getByRole("checkbox", { name: "Launch Junban at login" }));
    await waitFor(() => expect(desktopRuntimeMock.mutateAutostart).toHaveBeenCalledWith(true));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeChecked(),
    );
    // Reconciled success status — not an error alert.
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(screen.getByRole("status")).toBeDefined());
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("enabled");
    expect(status.textContent).toContain("despite the error");
  });

  it("status retry reads status only and never repeats enable/disable", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    desktopRuntimeMock.getAutostart
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValue(true);
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).not.toBeChecked(),
    );
    await user.click(screen.getByRole("checkbox", { name: "Launch Junban at login" }));
    await waitFor(() =>
      expect(screen.getByText(/Could not confirm the login-start status/i)).toBeDefined(),
    );

    const mutateCallCount = desktopRuntimeMock.mutateAutostart.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    // Retry reads status; it does not repeat the mutation.
    await waitFor(() => expect(desktopRuntimeMock.getAutostart).toHaveBeenCalledTimes(3));
    expect(desktopRuntimeMock.mutateAutostart.mock.calls.length).toBe(mutateCallCount);
    // Status recovered → toggle reappears reflecting actual state.
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeChecked(),
    );
  });

  it("explains login starts hidden in the tray and quit stops it", async () => {
    desktopRuntimeMock.authority = makeAuthority();
    desktopRuntimeMock.getAutostart.mockResolvedValue(false);
    render(<DataTab />);
    await screen.findByText("SQLite");
    await waitFor(() =>
      expect(screen.getByText(/Starts Junban hidden in the tray at OS login/i)).toBeDefined(),
    );
    expect(screen.getByText(/explicit Quit stops everything/i)).toBeDefined();
  });
});

describe("DataTab hosted access accessible roles and names", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    tauriMock.isTauri = true;
    desktopRuntimeMock.getAutostart.mockResolvedValue(false);
    desktopRuntimeMock.mutateAutostart.mockResolvedValue(undefined);
    desktopRuntimeMock.setHostedAccess.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.rotateToken.mockResolvedValue(makeAuthority());
    desktopRuntimeMock.retryConfig.mockResolvedValue(makeAuthority());
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite", path: "/data/junban.db" });
    mockExportAllData.mockResolvedValue({ tasks: [], projects: [], tags: [] });
    mockListProjects.mockResolvedValue([]);
    operationMocks.state = { phase: "idle", identity: null, result: null, error: null };
    operationMocks.canRetryRestore = vi.fn(() => false);
    operationMocks.canCancelRestore = vi.fn(() => true);
  });

  afterEach(() => {
    cleanup();
  });

  it("labels all interactive controls with accessible names", async () => {
    desktopRuntimeMock.authority = makeAuthority({
      hostedAccess: true,
      hostnames: ["junban.tailnet.ts.net"],
    });
    render(<DataTab />);
    await screen.findByText("SQLite");
    // All controls are keyboard reachable and named.
    expect(screen.getByRole("checkbox", { name: "Enable hosted web access" })).toBeDefined();
    expect(screen.getByLabelText("Tailnet or MagicDNS hostname")).toBeDefined();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy Tailscale Serve command" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Reveal token" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Copy API token" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Rotate token" })).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "Launch Junban at login" })).toBeDefined();
  });

  it("uses aria-busy on the hosted form container while applying", async () => {
    desktopRuntimeMock.authority = makeAuthority({ hostedAccess: false, hostnames: [] });
    desktopRuntimeMock.setHostedAccess.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    render(<DataTab />);
    await screen.findByText("SQLite");

    await user.click(screen.getByRole("checkbox", { name: "Enable hosted web access" }));
    await user.type(screen.getByLabelText("Tailnet or MagicDNS hostname"), "junban.tailnet.ts.net");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    // The form container has aria-busy=true.
    const busyContainer = document.querySelector('[aria-busy="true"]');
    expect(busyContainer).not.toBeNull();
  });
});
