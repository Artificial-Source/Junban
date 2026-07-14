import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("lucide-react", () => ({
  BarChart3: (props: any) => <svg data-testid="bar-chart-icon" {...props} />,
  CalendarDays: (props: any) => <svg data-testid="calendar-days-icon" {...props} />,
  CheckCircle2: (props: any) => <svg data-testid="check-circle-icon" {...props} />,
  Columns3: (props: any) => <svg data-testid="columns-icon" {...props} />,
  Compass: (props: any) => <svg data-testid="compass-icon" {...props} />,
  X: (props: any) => <svg data-testid="x-icon" {...props} />,
  Search: (props: any) => <svg data-testid="search-icon" {...props} />,
  Download: (props: any) => <svg data-testid="download-icon" {...props} />,
  Lightbulb: (props: any) => <svg data-testid="lightbulb-icon" {...props} />,
  List: (props: any) => <svg data-testid="list-icon" {...props} />,
  Trash2: (props: any) => <svg data-testid="trash-icon" {...props} />,
  Loader2: (props: any) => <svg data-testid="loader-icon" {...props} />,
  ExternalLink: (props: any) => <svg data-testid="external-link" {...props} />,
  Play: (props: any) => <svg data-testid="play-icon" {...props} />,
  Puzzle: (props: any) => <svg data-testid="puzzle-icon" {...props} />,
  Shield: (props: any) => <svg data-testid="shield-icon" {...props} />,
  Target: (props: any) => <svg data-testid="target-icon" {...props} />,
  Timer: (props: any) => <svg data-testid="timer-icon" {...props} />,
  XCircle: (props: any) => <svg data-testid="x-circle-icon" {...props} />,
  Zap: (props: any) => <svg data-testid="zap-icon" {...props} />,
  ArrowLeft: (props: any) => <svg data-testid="arrow-left" {...props} />,
}));

const mockGetPluginStore = vi.fn();
const mockInstallPlugin = vi.fn();
const mockUninstallPlugin = vi.fn();
const mockTogglePlugin = vi.fn();
const mockRefreshPlugins = vi.fn();
const mockRefreshViews = vi.fn();
const mockRefreshPanels = vi.fn();
const mockRefreshStatusBar = vi.fn();
const mockRefreshCommands = vi.fn();

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getPluginStore: (...args: any[]) => mockGetPluginStore(...args),
    installPlugin: (...args: any[]) => mockInstallPlugin(...args),
    uninstallPlugin: (...args: any[]) => mockUninstallPlugin(...args),
    togglePlugin: (...args: any[]) => mockTogglePlugin(...args),
    getPluginSettings: vi.fn().mockResolvedValue({}),
    updatePluginSetting: vi.fn().mockResolvedValue(undefined),
  },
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
        plugins: [],
        reconciliationState,
        reconcileAppliedMutation,
        retryPluginReconciliation: () =>
          reconcileAppliedMutation(reconciliationState?.message ?? "Plugin change applied"),
      };
    },
  };
});

vi.mock("../../../src/ui/hooks/useFocusTrap.js", () => ({
  useFocusTrap: vi.fn(),
}));

vi.mock("../../../src/ui/hooks/useIsMobile.js", () => ({
  useIsMobile: () => false,
}));

vi.mock("../../../src/ui/components/PluginCard.js", () => ({
  getGradient: () => ["from-blue-500", "to-cyan-500"],
  formatDownloads: (n: number) => String(n),
  PluginSettings: () => <div data-testid="plugin-settings" />,
}));

import { PluginBrowser } from "../../../src/ui/components/PluginBrowser.js";

describe("PluginBrowser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInstallPlugin.mockResolvedValue(undefined);
    mockUninstallPlugin.mockResolvedValue(undefined);
    mockTogglePlugin.mockResolvedValue(undefined);
    mockRefreshPlugins.mockResolvedValue(undefined);
    mockRefreshViews.mockResolvedValue(undefined);
    mockRefreshPanels.mockResolvedValue(undefined);
    mockRefreshStatusBar.mockResolvedValue(undefined);
    mockRefreshCommands.mockResolvedValue(undefined);
    mockGetPluginStore.mockResolvedValue({
      plugins: [
        {
          id: "test-plugin",
          name: "Test Plugin",
          description: "A test plugin",
          author: "Test Author",
          version: "1.0.0",
          tags: ["productivity"],
          downloads: 100,
          downloadUrl: "https://example.com/plugin.tar.gz",
          sha256: "a".repeat(64),
        },
      ],
    });
  });

  it("renders nothing when closed", () => {
    const { container } = render(<PluginBrowser open={false} onClose={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders the Community Plugins header when open", async () => {
    render(<PluginBrowser open={true} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("Community Plugins")).toBeDefined();
    });
  });

  it("shows plugin list after loading", async () => {
    render(<PluginBrowser open={true} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("Test Plugin")).toBeDefined();
    });
  });

  it("shows typed registry failures instead of presenting them as an empty store", async () => {
    mockGetPluginStore.mockRejectedValueOnce(
      new Error("Plugin registry is invalid; schema version 2 is required"),
    );

    render(<PluginBrowser open={true} onClose={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to load plugin registry: Plugin registry is invalid; schema version 2 is required",
    );
    expect(screen.queryByText("No plugins available.")).toBeNull();
  });

  it("sanitizes URLs in registry failures before rendering them", async () => {
    mockGetPluginStore.mockRejectedValueOnce(
      new Error(
        "Request failed at https://user:pass@example.com/sources.json?token=secret#fragment",
      ),
    );

    render(<PluginBrowser open={true} onClose={vi.fn()} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("https://example.com/sources.json");
    expect(alert.textContent).not.toContain("user");
    expect(alert.textContent).not.toContain("secret");
    expect(alert.textContent).not.toContain("fragment");
  });

  it("renders search input", async () => {
    render(<PluginBrowser open={true} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Search plugins...")).toBeDefined();
    });
  });

  it("filters plugins by search query", async () => {
    render(<PluginBrowser open={true} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("Test Plugin")).toBeDefined();
    });
    const searchInput = screen.getByPlaceholderText("Search plugins...");
    fireEvent.change(searchInput, { target: { value: "nonexistent" } });
    await waitFor(() => {
      expect(screen.getByText("No plugins match your search.")).toBeDefined();
    });
  });

  it("passes registry integrity metadata when installing", async () => {
    render(<PluginBrowser open={true} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("Test Plugin"));
    const installButton = await screen.findByRole("button", { name: "Install" });

    fireEvent.click(installButton);

    await waitFor(() => {
      expect(mockInstallPlugin).toHaveBeenCalledWith(
        "test-plugin",
        "https://example.com/plugin.tar.gz",
        "a".repeat(64),
      );
    });
  });

  it("does not repeat an applied install when reconciliation refresh fails", async () => {
    mockRefreshViews.mockRejectedValueOnce(new Error("views refresh failed"));
    render(<PluginBrowser open={true} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("Test Plugin"));
    fireEvent.click(await screen.findByRole("button", { name: "Install" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Test Plugin installation applied; refresh pending");
    expect(alert).toHaveTextContent("views refresh failed");
    expect(screen.getByRole("button", { name: "Install" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Retry refresh" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(mockInstallPlugin).toHaveBeenCalledTimes(1);
    expect(mockRefreshPlugins).toHaveBeenCalledTimes(2);
  });

  it("renders filter tabs", async () => {
    render(<PluginBrowser open={true} onClose={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("All")).toBeDefined();
    });
    expect(screen.getByText("Installed")).toBeDefined();
    expect(screen.getByText("Not Installed")).toBeDefined();
  });

  it("calls onClose when close button is clicked", async () => {
    const onClose = vi.fn();
    render(<PluginBrowser open={true} onClose={onClose} />);
    await waitFor(() => {
      expect(screen.getByText("Community Plugins")).toBeDefined();
    });
    // Close button is the X button in the header
    const closeButtons = screen.getAllByRole("button");
    const closeBtn = closeButtons.find((b) => b.querySelector("[data-testid='x-icon']"));
    if (closeBtn) {
      fireEvent.click(closeBtn);
      expect(onClose).toHaveBeenCalled();
    }
  });
});
