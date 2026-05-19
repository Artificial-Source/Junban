import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockIsTauri = vi.hoisted(() => vi.fn(() => false));
const mockShellOpen = vi.hoisted(() => vi.fn());
const desktopUpdaterMocks = vi.hoisted(() => ({
  checkForDesktopUpdate: vi.fn(),
  installDesktopUpdate: vi.fn(),
}));

vi.mock("lucide-react", () => ({
  ExternalLink: (props: any) => <svg data-testid="external-link" {...props} />,
  Bug: (props: any) => <svg data-testid="bug-icon" {...props} />,
  MessageSquarePlus: (props: any) => <svg data-testid="feature-icon" {...props} />,
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: mockIsTauri,
}));

vi.mock("@tauri-apps/plugin-shell", () => ({
  open: mockShellOpen,
}));

vi.mock("../../../src/ui/api/desktop-updater.js", () => ({
  checkForDesktopUpdate: desktopUpdaterMocks.checkForDesktopUpdate,
  installDesktopUpdate: desktopUpdaterMocks.installDesktopUpdate,
  getDesktopUpdateErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Update failed.",
}));

vi.mock("../../../src/config/defaults.js", () => ({
  APP_VERSION: "1.0.0",
}));

const mockGetStorageInfo = vi.fn();
const mockExportAllData = vi.fn();
const mockListPlugins = vi.fn();

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getStorageInfo: (...args: any[]) => mockGetStorageInfo(...args),
    exportAllData: (...args: any[]) => mockExportAllData(...args),
    listPlugins: (...args: any[]) => mockListPlugins(...args),
  },
}));

import { AboutTab } from "../../../src/ui/views/settings/AboutTab.js";

async function renderAboutTab() {
  render(<AboutTab />);
  await waitFor(() => {
    expect(screen.getByText("System Info")).toBeDefined();
  });
}

describe("AboutTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTauri.mockReturnValue(false);
    mockShellOpen.mockResolvedValue(undefined);
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue(null);
    desktopUpdaterMocks.installDesktopUpdate.mockResolvedValue(undefined);
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite" });
    mockExportAllData.mockResolvedValue({ tasks: [1, 2, 3] });
    mockListPlugins.mockResolvedValue([1, 2]);
  });

  it("renders app name and version", async () => {
    await renderAboutTab();
    expect(
      screen.getByText((_, element) => element?.textContent === "Junban v1.0.0"),
    ).toBeDefined();
    expect(screen.getByText("v1.0.0")).toBeDefined();
  });

  it("renders app description", async () => {
    await renderAboutTab();
    expect(screen.getByText(/local-first task manager/)).toBeDefined();
  });

  it("renders feedback links", async () => {
    await renderAboutTab();
    expect(screen.getByText("Report a Bug")).toBeDefined();
    expect(screen.getByText("Request a Feature")).toBeDefined();
  });

  it("renders bug report link with correct href", async () => {
    await renderAboutTab();
    const link = screen.getByText("Report a Bug").closest("a");
    expect(link?.getAttribute("href")).toContain("issues/new");
    expect(link?.getAttribute("href")).toContain("bug");
  });

  it("opens release links through the Tauri shell opener", async () => {
    mockIsTauri.mockReturnValue(true);
    await renderAboutTab();

    fireEvent.click(screen.getByText("View latest release"));
    await waitFor(() => {
      expect(mockShellOpen).toHaveBeenCalledWith(
        "https://github.com/Artificial-Source/Junban/releases/latest",
      );
    });

    fireEvent.click(screen.getByText("View changelog"));
    await waitFor(() => {
      expect(mockShellOpen).toHaveBeenCalledWith(
        "https://github.com/Artificial-Source/Junban/blob/main/CHANGELOG.md",
      );
    });
  });

  it("checks for updates and installs the pending desktop update", async () => {
    const update = {
      version: "1.0.10",
      body: "Release notes",
      downloadAndInstall: vi.fn(),
    };
    mockIsTauri.mockReturnValue(true);
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue(update);

    await renderAboutTab();
    fireEvent.click(screen.getByText("Check for Updates"));

    await waitFor(() => {
      expect(screen.getByText("Update available: v1.0.10")).toBeDefined();
    });
    expect(screen.getByText("Release notes")).toBeDefined();

    fireEvent.click(screen.getByText("Install and Restart"));

    await waitFor(() => {
      expect(desktopUpdaterMocks.installDesktopUpdate).toHaveBeenCalledWith(
        update,
        expect.any(Function),
      );
    });
  });

  it("shows updater errors instead of failing silently", async () => {
    const update = {
      version: "1.0.10",
      downloadAndInstall: vi.fn(),
    };
    mockIsTauri.mockReturnValue(true);
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue(update);
    desktopUpdaterMocks.installDesktopUpdate.mockRejectedValue(
      new Error("restart permission denied"),
    );

    await renderAboutTab();
    fireEvent.click(screen.getByText("Check for Updates"));
    await screen.findByText("Update available: v1.0.10");

    fireEvent.click(screen.getByText("Install and Restart"));

    await waitFor(() => {
      expect(screen.getByText("restart permission denied")).toBeDefined();
    });
  });

  it("prevents a new update check while installation is running", async () => {
    const update = {
      version: "1.0.10",
      downloadAndInstall: vi.fn(),
    };
    let finishInstall: () => void = () => {};
    mockIsTauri.mockReturnValue(true);
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue(update);
    desktopUpdaterMocks.installDesktopUpdate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishInstall = resolve;
        }),
    );

    await renderAboutTab();
    const checkButton = screen.getByText("Check for Updates") as HTMLButtonElement;
    fireEvent.click(checkButton);
    await screen.findByText("Update available: v1.0.10");

    fireEvent.click(screen.getByText("Install and Restart"));

    await waitFor(() => {
      expect(screen.getByText("Installing...")).toBeDefined();
    });
    expect(checkButton.disabled).toBe(true);

    finishInstall();
  });

  it("renders open source credits section", async () => {
    await renderAboutTab();
    expect(screen.getByText("Open Source Credits")).toBeDefined();
  });

  it("renders credit categories", async () => {
    await renderAboutTab();
    expect(screen.getByText("AI & Machine Learning")).toBeDefined();
    expect(screen.getByText("Frontend")).toBeDefined();
    expect(screen.getByText("Database & Storage")).toBeDefined();
  });

  it("renders individual credits with links", async () => {
    await renderAboutTab();
    expect(screen.getByText("React")).toBeDefined();
    expect(screen.getByText("Vitest")).toBeDefined();
    expect(screen.getByText("Tailwind CSS")).toBeDefined();
  });

  it("renders system info after loading", async () => {
    await renderAboutTab();
    expect(screen.getByText("SQLite")).toBeDefined();
  });

  it("renders footer with Artificial Source mention", async () => {
    await renderAboutTab();
    expect(screen.getByText("Artificial Source")).toBeDefined();
    expect(screen.getByText(/Licensed under MIT/)).toBeDefined();
  });
});
