import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("lucide-react", () => ({
  Puzzle: (props: any) => <svg data-testid="puzzle-icon" {...props} />,
  Search: (props: any) => <svg data-testid="search-icon" {...props} />,
  ShieldCheck: (props: any) => <svg data-testid="shield-check-icon" {...props} />,
  ShieldAlert: (props: any) => <svg data-testid="shield-alert-icon" {...props} />,
}));

const mockRefreshPlugins = vi.fn().mockResolvedValue(undefined);
const mockRefreshViews = vi.fn().mockResolvedValue(undefined);
const mockRefreshPanels = vi.fn().mockResolvedValue(undefined);
const mockRefreshStatusBar = vi.fn().mockResolvedValue(undefined);
const mockRefreshCommands = vi.fn().mockResolvedValue(undefined);
const mockTogglePlugin = vi.fn().mockResolvedValue(undefined);
const mockApprovePluginPermissions = vi.fn().mockResolvedValue(undefined);
const mockRevokePluginPermissions = vi.fn().mockResolvedValue(undefined);
const mockSetCommunityPluginsEnabled = vi.fn().mockResolvedValue(undefined);
const mockRefreshSettings = vi.fn().mockResolvedValue(undefined);
const mockPluginResourceStates = vi.hoisted(() => ({
  plugins: { status: "ready", hasData: true, error: null as string | null },
  commands: { status: "ready", hasData: true, error: null as string | null },
  statusBar: { status: "ready", hasData: true, error: null as string | null },
  panels: { status: "ready", hasData: true, error: null as string | null },
  views: { status: "ready", hasData: true, error: null as string | null },
}));

vi.mock("../../../src/ui/context/PluginContext.js", async () => {
  const React = await import("react");
  return {
    usePluginContext: () => {
      const [reconciliationState, setReconciliationState] = React.useState<{
        message: string;
        error: string | null;
      } | null>(null);
      const refreshAll = () =>
        Promise.all([
          mockRefreshPlugins(),
          mockRefreshViews(),
          mockRefreshPanels(),
          mockRefreshStatusBar(),
          mockRefreshCommands(),
        ]);
      const reconcileAppliedMutation = async (message: string) => {
        setReconciliationState({ message, error: null });
        try {
          await refreshAll();
          setReconciliationState(null);
        } catch (error) {
          setReconciliationState({
            message,
            error: error instanceof Error ? error.message : "refresh failed",
          });
        }
      };
      return {
        resourceStates: mockPluginResourceStates,
        reconciliationState,
        plugins: [
          {
            id: "pomodoro",
            name: "Pomodoro Timer",
            description: "Focus timer",
            author: "ASF",
            version: "1.0.0",
            enabled: true,
            builtin: true,
            permissions: [],
            settings: [],
          },
          {
            id: "focus-mode",
            name: "Focus Mode",
            description: "Built-in focus helper",
            author: "ASF",
            version: "1.0.0",
            enabled: false,
            builtin: true,
            permissions: ["tasks:read"],
            settings: [],
          },
          {
            id: "community-plugin",
            name: "Community Plugin",
            description: "A community plugin",
            author: "User",
            version: "0.1.0",
            enabled: false,
            builtin: false,
            permissions: ["tasks:read"],
            settings: [],
          },
        ],
        refreshPlugins: (...args: any[]) => mockRefreshPlugins(...args),
        reconcileAppliedMutation,
        retryPluginReconciliation: () =>
          reconcileAppliedMutation(reconciliationState?.message ?? "Plugin change applied"),
      };
    },
  };
});

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    togglePlugin: (...args: any[]) => mockTogglePlugin(...args),
    approvePluginPermissions: (...args: any[]) => mockApprovePluginPermissions(...args),
    revokePluginPermissions: (...args: any[]) => mockRevokePluginPermissions(...args),
    setCommunityPluginsEnabled: (...args: any[]) => mockSetCommunityPluginsEnabled(...args),
  },
}));

vi.mock("../../../src/ui/components/PluginCard.js", () => ({
  PluginCard: ({ plugin, onToggle, onRevoke, onRequestApproval, mutationDisabled }: any) => (
    <div data-testid={`plugin-card-${plugin.id}`}>
      <span>{plugin.name}</span>
      {onToggle && (
        <button data-testid={`toggle-${plugin.id}`} disabled={mutationDisabled} onClick={onToggle}>
          Toggle
        </button>
      )}
      {onRequestApproval && (
        <button
          data-testid={`approve-${plugin.id}`}
          disabled={mutationDisabled}
          onClick={onRequestApproval}
        >
          Approve
        </button>
      )}
      {onRevoke && (
        <button data-testid={`revoke-${plugin.id}`} disabled={mutationDisabled} onClick={onRevoke}>
          Revoke
        </button>
      )}
    </div>
  ),
}));

vi.mock("../../../src/ui/components/PluginBrowser.js", () => ({
  PluginBrowser: ({ open }: any) => (open ? <div data-testid="plugin-browser">Browser</div> : null),
}));

vi.mock("../../../src/ui/components/PermissionDialog.js", () => ({
  PermissionDialog: ({ onApprove }: any) => (
    <div data-testid="permission-dialog">
      Permission Dialog
      <button data-testid="permission-approve" onClick={() => onApprove(["tasks:read"])}>
        Confirm Approve
      </button>
    </div>
  ),
}));

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { community_plugins_enabled: "false" },
    loaded: true,
    updateSetting: vi.fn(),
    refreshSettings: (...args: any[]) => mockRefreshSettings(...args),
  }),
}));

vi.mock("../../../src/ui/views/settings/components.js", () => ({
  Toggle: ({ enabled, onToggle, label }: any) => (
    <input
      data-testid="toggle-component"
      type="checkbox"
      aria-label={label}
      checked={enabled}
      onChange={onToggle}
    />
  ),
}));

import { PluginsTab } from "../../../src/ui/views/settings/PluginsTab.js";

describe("PluginsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRefreshPlugins.mockResolvedValue(undefined);
    mockRefreshViews.mockResolvedValue(undefined);
    mockRefreshPanels.mockResolvedValue(undefined);
    mockRefreshStatusBar.mockResolvedValue(undefined);
    mockRefreshCommands.mockResolvedValue(undefined);
    mockPluginResourceStates.plugins.status = "ready";
    mockPluginResourceStates.plugins.hasData = true;
    mockPluginResourceStates.plugins.error = null;
  });

  it("renders load errors with retry instead of an empty-state claim", () => {
    mockPluginResourceStates.plugins.status = "error";
    mockPluginResourceStates.plugins.hasData = false;
    mockPluginResourceStates.plugins.error = "backend unavailable";

    render(<PluginsTab />);

    expect(screen.getByRole("alert")).toHaveTextContent("Extensions could not be loaded");
    expect(screen.queryByText("No built-in extensions available.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry extensions" }));
    expect(mockRefreshPlugins).toHaveBeenCalledTimes(1);
  });

  it("keeps last-known plugin cards visible after a refresh failure", () => {
    mockPluginResourceStates.plugins.status = "error";
    mockPluginResourceStates.plugins.hasData = true;
    mockPluginResourceStates.plugins.error = "refresh failed";

    render(<PluginsTab />);

    expect(screen.getByRole("alert")).toHaveTextContent("Showing the last known extensions");
    expect(screen.getByText("Pomodoro Timer")).toBeInTheDocument();
  });

  it("renders built-in plugins section", () => {
    render(<PluginsTab />);
    expect(screen.getByText("Built-in Extensions")).toBeDefined();
    expect(screen.getByText("Pomodoro Timer")).toBeDefined();
  });

  it("renders community plugins with a named checked-state control", () => {
    render(<PluginsTab />);
    expect(screen.getByText("Community Plugins")).toBeDefined();
    expect(screen.getByText("Community Plugin")).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "Community plugins" })).not.toBeChecked();
  });

  it("renders search input", () => {
    render(<PluginsTab />);
    expect(screen.getByPlaceholderText("Search plugins...")).toBeDefined();
  });

  it("filters plugins by search query", () => {
    render(<PluginsTab />);
    const searchInput = screen.getByPlaceholderText("Search plugins...");
    fireEvent.change(searchInput, { target: { value: "Pomodoro" } });
    expect(screen.getByText("Pomodoro Timer")).toBeDefined();
    expect(screen.queryByText("Community Plugin")).toBeNull();
  });

  it("shows no results message for non-matching search", () => {
    render(<PluginsTab />);
    const searchInput = screen.getByPlaceholderText("Search plugins...");
    fireEvent.change(searchInput, { target: { value: "xyznonexistent" } });
    expect(screen.getByText("No plugins match your search.")).toBeDefined();
  });

  it("renders browse community plugins button", () => {
    render(<PluginsTab />);
    expect(screen.getByText("Browse Community Plugins")).toBeDefined();
  });

  it("opens plugin browser on button click", async () => {
    render(<PluginsTab />);
    fireEvent.click(screen.getByText("Browse Community Plugins"));
    await waitFor(() => {
      expect(screen.getByTestId("plugin-browser")).toBeDefined();
    });
  });

  it("calls toggle on built-in plugin", async () => {
    render(<PluginsTab />);
    fireEvent.click(screen.getByTestId("toggle-pomodoro"));
    await waitFor(() => {
      expect(mockTogglePlugin).toHaveBeenCalledWith("pomodoro");
    });
  });

  it("asks for permissions before enabling a disabled built-in plugin", async () => {
    render(<PluginsTab />);

    fireEvent.click(screen.getByTestId("toggle-focus-mode"));

    await waitFor(() => {
      expect(screen.getByTestId("permission-dialog")).toBeDefined();
    });
    expect(mockTogglePlugin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("permission-approve"));

    await waitFor(() => {
      expect(mockApprovePluginPermissions).toHaveBeenCalledWith("focus-mode", ["tasks:read"]);
    });
    expect(mockRefreshPlugins).toHaveBeenCalled();
    expect(mockRefreshViews).toHaveBeenCalled();
    expect(mockRefreshPanels).toHaveBeenCalled();
    expect(mockRefreshStatusBar).toHaveBeenCalled();
    expect(mockRefreshCommands).toHaveBeenCalled();
  });

  it("enables community plugins through the dedicated plugin mode API", async () => {
    render(<PluginsTab />);

    fireEvent.click(screen.getByText("Turn off Restricted Mode"));
    expect(screen.getByRole("dialog", { name: "Enable community plugins?" })).toBeDefined();
    expect(screen.getByText("Keep Restricted")).toHaveFocus();
    fireEvent.click(screen.getByText("I understand, enable"));

    await waitFor(() => {
      expect(mockSetCommunityPluginsEnabled).toHaveBeenCalledWith(true);
    });
    expect(mockRefreshSettings).toHaveBeenCalled();
  });

  it("closes the community plugin safety dialog with Escape", () => {
    render(<PluginsTab />);

    fireEvent.click(screen.getByText("Turn off Restricted Mode"));
    expect(screen.getByRole("dialog", { name: "Enable community plugins?" })).toBeDefined();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Enable community plugins?" })).toBeNull();
  });

  it("reports an applied mutation with refresh pending and retries only reads", async () => {
    mockRefreshViews.mockRejectedValueOnce(new Error("views refresh failed"));

    render(<PluginsTab />);
    fireEvent.click(screen.getByTestId("toggle-pomodoro"));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Plugin state change applied; refresh pending",
      );
    });
    expect(screen.getByRole("alert")).toHaveTextContent("views refresh failed");
    expect(screen.getByTestId("toggle-pomodoro")).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Retry refresh" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(mockTogglePlugin).toHaveBeenCalledTimes(1);
    expect(mockRefreshPlugins).toHaveBeenCalledTimes(2);
  });

  it("never resubmits an applied permission approval when refresh is pending", async () => {
    mockRefreshViews.mockRejectedValueOnce(new Error("views refresh failed"));
    render(<PluginsTab />);
    fireEvent.click(screen.getByTestId("approve-community-plugin"));
    fireEvent.click(await screen.findByTestId("permission-approve"));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Plugin permission approval applied; refresh pending",
      ),
    );
    expect(screen.queryByTestId("permission-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("approve-community-plugin")).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Retry refresh" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(mockApprovePluginPermissions).toHaveBeenCalledTimes(1);
  });

  it("shows an error message when toggle fails", async () => {
    mockTogglePlugin.mockRejectedValueOnce(new Error("toggle failed"));

    render(<PluginsTab />);
    fireEvent.click(screen.getByTestId("toggle-pomodoro"));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("toggle failed");
    });
  });

  it("shows an error message when revoke fails", async () => {
    mockRevokePluginPermissions.mockRejectedValueOnce(new Error("revoke failed"));

    render(<PluginsTab />);
    fireEvent.click(screen.getByTestId("revoke-community-plugin"));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("revoke failed");
    });
  });

  it("shows an error message when approval fails", async () => {
    mockApprovePluginPermissions.mockRejectedValueOnce(new Error("approve failed"));

    render(<PluginsTab />);
    fireEvent.click(screen.getByTestId("approve-community-plugin"));

    await waitFor(() => {
      expect(screen.getByTestId("permission-dialog")).toBeDefined();
    });

    fireEvent.click(screen.getByTestId("permission-approve"));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("approve failed");
    });
  });
});
