import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mockIsTauri = vi.hoisted(() => vi.fn(() => false));
const mockShellOpen = vi.hoisted(() => vi.fn());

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
