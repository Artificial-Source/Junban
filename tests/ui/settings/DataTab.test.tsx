import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => tauriMock.isTauri,
}));

vi.mock("lucide-react", () => ({
  ChevronDown: (props: any) => <svg data-testid="chevron-down" {...props} />,
  ChevronUp: (props: any) => <svg data-testid="chevron-up" {...props} />,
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
  COMPLETE_BACKUP_MAX_UTF8_BYTES: 256 * 1024 * 1024,
}));

import { DataTab } from "../../../src/ui/views/settings/DataTab.js";

describe("DataTab", () => {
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

  it("hides arbitrary Remote Server configuration in every desktop runtime", async () => {
    tauriMock.isTauri = true;

    render(<DataTab />);

    expect(screen.queryByText("Remote server")).toBeNull();
    expect(screen.queryByLabelText("Server URL")).toBeNull();
    expect(screen.getByText(/Packaged desktop builds use direct local data/)).toBeDefined();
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

  it("refuses files exceeding the 256 MiB limit before reading", async () => {
    render(<DataTab />);
    await screen.findByText("SQLite");

    const file = new File(["x"], "big.json", { type: "application/json" });
    Object.defineProperty(file, "size", { value: 256 * 1024 * 1024 + 1 });

    const input = screen
      .getByRole("button", { name: "Restore complete backup" })
      .closest("div")!
      .querySelector('input[type="file"]')!;
    await fireEvent.change(input, { target: { files: [file] } });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("exceeds the 256 MiB limit");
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
