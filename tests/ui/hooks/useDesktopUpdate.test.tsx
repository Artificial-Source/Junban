import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDesktopUpdate } from "../../../src/ui/hooks/useDesktopUpdate.js";

const mockIsTauri = vi.hoisted(() => vi.fn(() => true));
const desktopUpdaterMocks = vi.hoisted(() => ({
  checkForDesktopUpdate: vi.fn(),
  installDesktopUpdate: vi.fn(),
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: mockIsTauri,
}));

vi.mock("../../../src/ui/api/desktop-updater.js", () => ({
  checkForDesktopUpdate: desktopUpdaterMocks.checkForDesktopUpdate,
  installDesktopUpdate: desktopUpdaterMocks.installDesktopUpdate,
  getDesktopUpdateErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Update failed.",
}));

function UpdateHarness({ autoCheck = false }: { autoCheck?: boolean }) {
  const updater = useDesktopUpdate({ autoCheck, autoCheckDelayMs: 0 });

  return (
    <div>
      <div data-testid="status">{updater.status}</div>
      <div data-testid="version">{updater.update?.version ?? "none"}</div>
      <div data-testid="error">{updater.errorMessage ?? "none"}</div>
      <div data-testid="progress">{updater.progress?.percent ?? "none"}</div>
      <button onClick={() => void updater.checkForUpdate()}>Check</button>
      <button onClick={() => void updater.installUpdate()}>Install</button>
      <button onClick={updater.dismissUpdate}>Dismiss</button>
    </div>
  );
}

describe("useDesktopUpdate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTauri.mockReturnValue(true);
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue(null);
    desktopUpdaterMocks.installDesktopUpdate.mockResolvedValue(undefined);
  });

  it("checks for desktop updates on startup when auto-check is enabled", async () => {
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue({
      version: "1.0.10",
      downloadAndInstall: vi.fn(),
    });

    render(<UpdateHarness autoCheck />);

    await waitFor(() => {
      expect(screen.getByTestId("status")).toHaveTextContent("available");
    });
    expect(screen.getByTestId("version")).toHaveTextContent("1.0.10");
  });

  it("installs with progress and surfaces updater failures", async () => {
    const update = { version: "1.0.10", downloadAndInstall: vi.fn() };
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue(update);
    desktopUpdaterMocks.installDesktopUpdate.mockImplementation(async (_update, onEvent) => {
      onEvent?.({ event: "Started", data: { contentLength: 100 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 25 } });
      throw new Error("restart permission denied");
    });

    render(<UpdateHarness />);
    fireEvent.click(screen.getByText("Check"));
    await screen.findByText("available");

    fireEvent.click(screen.getByText("Install"));

    await waitFor(() => {
      expect(screen.getByTestId("status")).toHaveTextContent("error");
    });
    expect(screen.getByTestId("progress")).toHaveTextContent("25");
    expect(screen.getByTestId("error")).toHaveTextContent("restart permission denied");
  });

  it("ignores update checks while an install is running", async () => {
    const update = { version: "1.0.10", downloadAndInstall: vi.fn() };
    let finishInstall: () => void = () => {};
    desktopUpdaterMocks.checkForDesktopUpdate.mockResolvedValue(update);
    desktopUpdaterMocks.installDesktopUpdate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishInstall = resolve;
        }),
    );

    render(<UpdateHarness />);
    fireEvent.click(screen.getByText("Check"));
    await screen.findByText("available");

    fireEvent.click(screen.getByText("Install"));
    await waitFor(() => {
      expect(screen.getByTestId("status")).toHaveTextContent("installing");
    });

    fireEvent.click(screen.getByText("Check"));

    expect(desktopUpdaterMocks.checkForDesktopUpdate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("status")).toHaveTextContent("installing");

    finishInstall();
  });

  it("does not auto-check outside Tauri", async () => {
    mockIsTauri.mockReturnValue(false);

    render(<UpdateHarness autoCheck />);

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(desktopUpdaterMocks.checkForDesktopUpdate).not.toHaveBeenCalled();
    expect(screen.getByTestId("status")).toHaveTextContent("idle");
  });
});
