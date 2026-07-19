import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const tauriMock = vi.hoisted(() => ({ isTauri: false }));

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
