import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  desktopFailureListener: vi.fn(async () => () => undefined),
  handler: null as ((event: { payload: unknown }) => void) | null,
  invoke: vi.fn(async () => undefined),
  listen: vi.fn(async (_event: string, handler: (event: { payload: unknown }) => void) => {
    state.handler = handler;
    return () => {
      state.handler = null;
    };
  }),
  loadRuntime: vi.fn(),
  retryRuntime: vi.fn(),
  startApplication: vi.fn(() => () => undefined),
}));

vi.mock("../../src/ui/desktop-runtime-config.js", () => ({
  isPackagedDesktopRenderer: () => true,
  listenForPackagedDesktopRuntimeFailure: state.desktopFailureListener,
  loadPackagedDesktopRuntimeConfig: state.loadRuntime,
  loadPackagedQuickCaptureRuntimeConfig: vi.fn(),
  normalizeDesktopRuntimeError: (error: unknown) => ({
    code: "DESKTOP_SIDECAR_STARTUP_FAILED",
    message: error instanceof Error ? error.message : "startup failed",
    logLocation: "AppData/desktop-runtime/logs/sidecar.log",
  }),
  restorePackagedDesktopPreCutoverBackup: vi.fn(),
  retryPackagedDesktopRuntimeConfig: state.retryRuntime,
  setPackagedDesktopRuntimePort: vi.fn(),
}));
vi.mock("../../src/ui/start-application.js", () => ({
  startApplication: state.startApplication,
}));
vi.mock("../../src/ui/api/helpers.js", () => ({ useDirectServices: () => false }));
vi.mock("../../src/utils/tauri.js", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen: state.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: state.invoke }));
vi.mock("../../src/utils/diagnostics.js", () => ({ recordDiagnostic: vi.fn() }));

describe("packaged recovery native lifecycle", () => {
  beforeEach(() => {
    vi.resetModules();
    state.desktopFailureListener.mockClear();
    state.handler = null;
    state.invoke.mockReset();
    state.invoke.mockResolvedValue(undefined);
    state.listen.mockClear();
    state.loadRuntime.mockReset();
    state.retryRuntime.mockReset();
    state.startApplication.mockClear();
    document.body.innerHTML = '<div id="root"></div>';
    window.history.replaceState(null, "", "/");
  });

  it("blocks packaged runtime admission until an ambiguous native readiness invoke is retried", async () => {
    state.invoke.mockRejectedValueOnce(new Error("native readiness response lost"));
    state.retryRuntime.mockResolvedValue({});

    await import("../../src/ui/main.js");

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Junban could not open desktop storage");
    });
    expect(state.loadRuntime).not.toHaveBeenCalled();
    expect(state.startApplication).not.toHaveBeenCalled();
    expect(state.listen).toHaveBeenCalledTimes(1);
    expect(state.handler).not.toBeNull();

    const retry = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    retry?.click();

    await vi.waitFor(() => expect(state.startApplication).toHaveBeenCalledTimes(1));
    expect(state.retryRuntime).toHaveBeenCalledTimes(1);
    expect(state.listen).toHaveBeenCalledTimes(1);
    expect(
      state.invoke.mock.calls.filter(([command]) => command === "renderer_ready_for_shutdown"),
    ).toHaveLength(2);
  });

  it("acknowledges Quit after runtime admission fails without starting the application graph", async () => {
    state.loadRuntime.mockRejectedValue(new Error("sidecar migration failed"));

    await import("../../src/ui/main.js");

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Junban could not open desktop storage");
    });
    expect(state.startApplication).not.toHaveBeenCalled();
    expect(state.listen).toHaveBeenCalledTimes(1);
    expect(state.invoke).toHaveBeenCalledWith("renderer_ready_for_shutdown");

    state.handler?.({ payload: { action: "quit" } });

    await vi.waitFor(() => {
      expect(state.invoke).toHaveBeenCalledWith("complete_shutdown", { action: "quit" });
    });
    expect(state.startApplication).not.toHaveBeenCalled();
  });

  it("installs one lifecycle listener before successful admission and does not reinstall it with the application graph", async () => {
    state.loadRuntime.mockResolvedValue({});

    await import("../../src/ui/main.js");

    await vi.waitFor(() => expect(state.startApplication).toHaveBeenCalledTimes(1));
    expect(state.listen).toHaveBeenCalledTimes(1);
    expect(state.invoke).toHaveBeenCalledTimes(1);
    expect(state.invoke).toHaveBeenLastCalledWith("renderer_ready_for_shutdown");
  });
});
