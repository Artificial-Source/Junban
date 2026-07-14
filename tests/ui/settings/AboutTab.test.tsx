import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { clearDiagnosticsForTests, recordDiagnostic } from "../../../src/utils/diagnostics.js";
import { clearErrorLog, getErrorLogEntries } from "../../../src/ui/errors/error-log.js";

const tauriMock = vi.hoisted(() => ({ isTauri: false }));
const updaterMock = vi.hoisted(() => ({ check: vi.fn(), restart: vi.fn() }));

vi.mock("lucide-react", () => ({
  ExternalLink: (props: any) => <svg data-testid="external-link" {...props} />,
  Bug: (props: any) => <svg data-testid="bug-icon" {...props} />,
  MessageSquarePlus: (props: any) => <svg data-testid="feature-icon" {...props} />,
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => tauriMock.isTauri,
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: (...args: any[]) => updaterMock.check(...args),
}));

vi.mock("../../../src/ui/context/ApplicationLifecycleContext.js", () => ({
  useApplicationLifecycle: () => ({ restart: updaterMock.restart }),
}));

vi.mock("../../../src/config/defaults.js", () => ({
  APP_VERSION: "1.0.0",
}));

const mockGetStorageInfo = vi.fn();
const mockExportAllData = vi.fn();
const mockListPlugins = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getStorageInfo: (...args: any[]) => mockGetStorageInfo(...args),
    exportAllData: (...args: any[]) => mockExportAllData(...args),
    listPlugins: (...args: any[]) => mockListPlugins(...args),
  },
}));

import { UpdaterProvider } from "../../../src/ui/context/UpdaterContext.js";
import { AboutTab } from "../../../src/ui/views/settings/AboutTab.js";

function AboutHarness({ open = true }: { open?: boolean }) {
  return <UpdaterProvider>{open ? <AboutTab /> : null}</UpdaterProvider>;
}

async function renderAboutTab() {
  const view = render(<AboutHarness />);
  await waitFor(() => {
    expect(mockGetStorageInfo).toHaveBeenCalled();
    expect(mockExportAllData).toHaveBeenCalled();
    expect(mockListPlugins).toHaveBeenCalled();
  });
  await waitFor(() => expect(screen.queryAllByText("Loading…")).toHaveLength(0));
  return view;
}

function systemInfoValue(label: "Storage" | "Tasks" | "Plugins"): HTMLElement {
  const labelElement = screen.getByText(label, { selector: "span" });
  const value = labelElement.nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error(`Missing ${label} system info value`);
  return value;
}

describe("AboutTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearDiagnosticsForTests();
    clearErrorLog();
    tauriMock.isTauri = false;
    updaterMock.check.mockReset();
    updaterMock.restart.mockReset().mockResolvedValue(undefined);
    mockGetStorageInfo.mockResolvedValue({ mode: "sqlite" });
    mockExportAllData.mockResolvedValue({ tasks: [1, 2, 3] });
    mockListPlugins.mockResolvedValue([1, 2]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders app name and version", async () => {
    await renderAboutTab();
    expect(screen.getByText(/ASF Junban/, { selector: "p" })).toBeDefined();
    expect(screen.getByText("v1.0.0")).toBeDefined();
  });

  it("renders app description", async () => {
    await renderAboutTab();
    expect(screen.getByText(/AI-native task manager/)).toBeDefined();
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

  it("shows independent unknown system values after initial read failures and retries them", async () => {
    mockGetStorageInfo
      .mockRejectedValueOnce(new Error("storage unavailable"))
      .mockResolvedValueOnce({ mode: "sqlite" });
    mockExportAllData
      .mockRejectedValueOnce(new Error("tasks unavailable"))
      .mockResolvedValueOnce({ tasks: [] });
    mockListPlugins
      .mockRejectedValueOnce(new Error("plugins unavailable"))
      .mockResolvedValueOnce([]);

    await renderAboutTab();

    expect(screen.getAllByRole("alert")).toHaveLength(3);
    expect(screen.getByText(/Storage could not be loaded/)).toHaveTextContent(
      "storage unavailable",
    );
    expect(screen.getByText(/Tasks could not be loaded/)).toHaveTextContent("tasks unavailable");
    expect(screen.getByText(/Plugins could not be loaded/)).toHaveTextContent(
      "plugins unavailable",
    );
    expect(systemInfoValue("Storage")).toHaveTextContent("Unknown");
    expect(systemInfoValue("Tasks")).toHaveTextContent("Unknown");
    expect(systemInfoValue("Plugins")).toHaveTextContent("Unknown");
    expect(screen.queryByText("SQLite")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry storage info" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry task count" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry plugin count" }));
    expect(await screen.findByText("SQLite")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryAllByRole("alert")).toHaveLength(0));
    expect(systemInfoValue("Tasks")).toHaveTextContent("0");
    expect(systemInfoValue("Plugins")).toHaveTextContent("0");
  });

  it("retries only the failed system resource", async () => {
    mockExportAllData
      .mockRejectedValueOnce(new Error("tasks unavailable"))
      .mockResolvedValueOnce({ tasks: [] });

    await renderAboutTab();

    expect(systemInfoValue("Storage")).toHaveTextContent("SQLite");
    expect(systemInfoValue("Plugins")).toHaveTextContent("2");
    expect(systemInfoValue("Tasks")).toHaveTextContent("Unknown");
    expect(mockGetStorageInfo).toHaveBeenCalledTimes(1);
    expect(mockListPlugins).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry task count" }));
    await waitFor(() => expect(systemInfoValue("Tasks")).toHaveTextContent("0"));
    expect(mockExportAllData).toHaveBeenCalledTimes(2);
    expect(mockGetStorageInfo).toHaveBeenCalledTimes(1);
    expect(mockListPlugins).toHaveBeenCalledTimes(1);
  });

  it("retains every last-known system value when a later refresh fails", async () => {
    await renderAboutTab();
    expect(systemInfoValue("Storage")).toHaveTextContent("SQLite");
    expect(systemInfoValue("Tasks")).toHaveTextContent("3");
    expect(systemInfoValue("Plugins")).toHaveTextContent("2");

    mockGetStorageInfo.mockRejectedValueOnce(new Error("storage refresh unavailable"));
    mockExportAllData.mockRejectedValueOnce(new Error("task refresh unavailable"));
    mockListPlugins.mockRejectedValueOnce(new Error("plugin refresh unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh system info" }));

    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(3));
    expect(systemInfoValue("Storage")).toHaveTextContent("SQLite");
    expect(systemInfoValue("Tasks")).toHaveTextContent("3");
    expect(systemInfoValue("Plugins")).toHaveTextContent("2");
    for (const alert of screen.getAllByRole("alert")) {
      expect(alert).toHaveTextContent("Showing the last known value");
    }
  });

  it("renders copyable error logs with backend diagnostics", async () => {
    recordDiagnostic("storage", "Recovered markdown rollback artifact", undefined, "warn");

    await renderAboutTab();

    expect(screen.getByText("Error Logs")).toBeDefined();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Error log output" }).value,
    ).toContain("Recovered markdown rollback artifact");
  });

  it("shows and records updater install failures", async () => {
    tauriMock.isTauri = true;
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Macintosh");
    const downloadAndInstall = vi.fn().mockRejectedValue(new Error("Read-only file system"));
    updaterMock.check.mockResolvedValue({
      version: "1.0.18",
      body: null,
      downloadAndInstall,
    });

    await renderAboutTab();
    fireEvent.click(screen.getByRole("button", { name: "Check for Updates" }));

    await screen.findByText("Update available: v1.0.18");
    fireEvent.click(screen.getByRole("button", { name: "Install and Restart" }));

    await screen.findByText("Update install failed: Read-only file system");
    expect(screen.getByText(/mounted DMG/)).toBeDefined();
    expect(getErrorLogEntries()[0]).toMatchObject({
      source: "updater.install",
      message: "Read-only file system",
    });
  });

  it("installs once and retries only restart after restart failure", async () => {
    tauriMock.isTauri = true;
    const downloadAndInstall = vi.fn().mockResolvedValue(undefined);
    updaterMock.check.mockResolvedValue({
      version: "1.0.20",
      body: null,
      downloadAndInstall,
    });
    updaterMock.restart
      .mockRejectedValueOnce(new Error("restart unavailable"))
      .mockResolvedValueOnce(undefined);

    const view = await renderAboutTab();
    fireEvent.click(screen.getByRole("button", { name: "Check for Updates" }));
    await screen.findByText("Update available: v1.0.20");
    fireEvent.click(screen.getByRole("button", { name: "Install and Restart" }));

    expect(await screen.findByText(/installed and awaiting restart/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check for Updates" })).toBeDisabled();

    view.rerender(<AboutHarness open={false} />);
    expect(screen.queryByText(/installed and awaiting restart/)).not.toBeInTheDocument();
    view.rerender(<AboutHarness />);
    expect(await screen.findByText(/installed and awaiting restart/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));

    await waitFor(() => expect(updaterMock.restart).toHaveBeenCalledTimes(2));
    expect(downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(updaterMock.check).toHaveBeenCalledTimes(1);
  });

  it("keeps an active install through About unmount and does not start another check", async () => {
    tauriMock.isTauri = true;
    const install = deferred<void>();
    const downloadAndInstall = vi.fn(() => install.promise);
    updaterMock.check.mockResolvedValue({
      version: "1.0.21",
      body: null,
      downloadAndInstall,
    });
    updaterMock.restart.mockRejectedValueOnce(new Error("restart unavailable"));

    const view = await renderAboutTab();
    fireEvent.click(screen.getByRole("button", { name: "Check for Updates" }));
    await screen.findByText("Update available: v1.0.21");
    fireEvent.click(screen.getByRole("button", { name: "Install and Restart" }));
    await waitFor(() => expect(downloadAndInstall).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Check for Updates" })).toBeDisabled();

    view.rerender(<AboutHarness open={false} />);
    await act(async () => install.resolve());
    await waitFor(() => expect(updaterMock.restart).toHaveBeenCalledTimes(1));

    view.rerender(<AboutHarness />);
    expect(await screen.findByText(/installed and awaiting restart/)).toBeInTheDocument();
    expect(downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(updaterMock.check).toHaveBeenCalledTimes(1);
  });

  it("sanitizes updater errors before displaying them", async () => {
    tauriMock.isTauri = true;
    updaterMock.check.mockRejectedValueOnce(
      new Error("failed at https://user:pass@example.com/update?token=secret#fragment"),
    );

    await renderAboutTab();
    fireEvent.click(screen.getByRole("button", { name: "Check for Updates" }));

    const message = await screen.findByText(/Update check failed/);
    expect(message).toHaveTextContent("https://example.com/update");
    expect(message.textContent).not.toContain("secret");
    expect(message.textContent).not.toContain("user:pass");
  });

  it("explains matching-package Linux updates and privilege requirements", async () => {
    tauriMock.isTauri = true;
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("Linux");
    const downloadAndInstall = vi.fn().mockRejectedValue(new Error("authentication failed"));
    updaterMock.check.mockResolvedValue({
      version: "1.0.18",
      body: null,
      downloadAndInstall,
    });

    await renderAboutTab();
    expect(screen.getByText(/same Linux package type you installed/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Check for Updates" }));
    await screen.findByText("Update available: v1.0.18");
    fireEvent.click(screen.getByRole("button", { name: "Install and Restart" }));

    await screen.findByText(/Debian and RPM updates require an administrator prompt/);
    expect(screen.queryByText(/intended for the AppImage install/)).toBeNull();
  });

  it("renders footer with ASF mention", async () => {
    await renderAboutTab();
    expect(screen.getByText("AI Strategic Forum")).toBeDefined();
    expect(screen.getByText(/Licensed under MIT/)).toBeDefined();
  });
});
