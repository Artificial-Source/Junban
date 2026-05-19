import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, act, waitFor } from "@testing-library/react";

const settingsApiMocks = vi.hoisted(() => ({
  getAllSettings: vi.fn().mockResolvedValue({}),
  setAppSetting: vi.fn().mockResolvedValue(undefined),
}));

const desktopServerMocks = vi.hoisted(() => ({
  getDesktopRemoteServerStatus: vi.fn().mockResolvedValue({
    available: true,
    running: false,
    port: 4823,
    localUrl: "http://127.0.0.1:4823",
  }),
}));

const desktopWindowMocks = vi.hoisted(() => ({
  setDesktopCloseToTray: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/ui/api/settings.js", () => settingsApiMocks);
vi.mock("../../../src/ui/api/desktop-server.js", () => ({
  DESKTOP_REMOTE_SERVER_STATUS_CHANGED_EVENT: "junban:desktop-remote-server-status-changed",
  getDesktopRemoteServerStatus: desktopServerMocks.getDesktopRemoteServerStatus,
}));
vi.mock("../../../src/ui/api/desktop-window.js", () => desktopWindowMocks);
vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => true,
}));

import { SettingsProvider, useGeneralSettings } from "../../../src/ui/context/SettingsContext.js";
import { DESKTOP_REMOTE_SERVER_STATUS_CHANGED_EVENT } from "../../../src/ui/api/desktop-server.js";

function TestConsumer() {
  const { settings, loaded, readOnly, updateSetting } = useGeneralSettings();
  return (
    <div>
      <span data-testid="loaded">{String(loaded)}</span>
      <span data-testid="read-only">{String(readOnly)}</span>
      <span data-testid="accent">{settings.accent_color}</span>
      <span data-testid="density">{settings.density}</span>
      <span data-testid="font-size">{settings.font_size}</span>
      <span data-testid="reduce-animations">{settings.reduce_animations}</span>
      <span data-testid="date-format">{settings.date_format}</span>
      <span data-testid="time-format">{settings.time_format}</span>
      <span data-testid="default-priority">{settings.default_priority}</span>
      <span data-testid="confirm-delete">{settings.confirm_delete}</span>
      <span data-testid="start-view">{settings.start_view}</span>
      <span data-testid="week-start">{settings.week_start}</span>
      <span data-testid="developer-mode">{settings.developer_mode}</span>
      <span data-testid="close-to-tray">{settings.close_to_tray}</span>
      <button data-testid="set-accent" onClick={() => updateSetting("accent_color", "#ef4444")}>
        Set accent
      </button>
      <button data-testid="set-density" onClick={() => updateSetting("density", "compact")}>
        Set density
      </button>
      <button data-testid="set-font-size" onClick={() => updateSetting("font_size", "large")}>
        Set font size
      </button>
      <button
        data-testid="set-reduce-animations"
        onClick={() => updateSetting("reduce_animations", "true")}
      >
        Set reduce animations
      </button>
      <button
        data-testid="set-developer-mode"
        onClick={() => updateSetting("developer_mode", "true")}
      >
        Set developer mode
      </button>
      <button
        data-testid="set-close-to-tray"
        onClick={() => updateSetting("close_to_tray", "false")}
      >
        Set close to tray
      </button>
    </div>
  );
}

describe("SettingsContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsApiMocks.getAllSettings.mockResolvedValue({});
    settingsApiMocks.setAppSetting.mockResolvedValue(undefined);
    desktopServerMocks.getDesktopRemoteServerStatus.mockResolvedValue({
      available: true,
      running: false,
      port: 4823,
      localUrl: "http://127.0.0.1:4823",
    });
    // Reset document element state
    document.documentElement.style.removeProperty("--color-accent");
    document.documentElement.style.removeProperty("--color-accent-hover");
    document.documentElement.classList.remove(
      "density-compact",
      "density-comfortable",
      "font-small",
      "font-large",
      "reduce-motion",
    );
  });

  it("provides default settings when none are stored", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    expect(screen.getByTestId("accent").textContent).toBe("#3b82f6");
    expect(screen.getByTestId("density").textContent).toBe("default");
    expect(screen.getByTestId("font-size").textContent).toBe("default");
    expect(screen.getByTestId("reduce-animations").textContent).toBe("false");
    expect(screen.getByTestId("date-format").textContent).toBe("relative");
    expect(screen.getByTestId("time-format").textContent).toBe("12h");
    expect(screen.getByTestId("default-priority").textContent).toBe("none");
    expect(screen.getByTestId("confirm-delete").textContent).toBe("true");
    expect(screen.getByTestId("start-view").textContent).toBe("inbox");
    expect(screen.getByTestId("week-start").textContent).toBe("sunday");
    expect(screen.getByTestId("close-to-tray").textContent).toBe("true");
  });

  it("loads settings from api on mount", async () => {
    settingsApiMocks.getAllSettings.mockResolvedValue({
      accent_color: "#ef4444",
      density: "compact",
      start_view: "today",
    });

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    expect(screen.getByTestId("accent").textContent).toBe("#ef4444");
    expect(screen.getByTestId("density").textContent).toBe("compact");
    expect(screen.getByTestId("start-view").textContent).toBe("today");
  });

  it("syncs the loaded close-to-tray setting to the desktop shell", async () => {
    settingsApiMocks.getAllSettings.mockResolvedValue({ close_to_tray: "false" });

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(desktopWindowMocks.setDesktopCloseToTray).toHaveBeenCalledWith(false);
    });

    expect(screen.getByTestId("close-to-tray").textContent).toBe("false");
  });

  it("updateSetting persists to api and updates context", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-accent").click();
    });

    expect(screen.getByTestId("accent").textContent).toBe("#ef4444");
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("accent_color", "#ef4444");
  });

  it("blocks updateSetting while remote access keeps settings read-only", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      window.dispatchEvent(
        new CustomEvent(DESKTOP_REMOTE_SERVER_STATUS_CHANGED_EVENT, {
          detail: {
            available: true,
            running: true,
            port: 4823,
            localUrl: "http://127.0.0.1:4823",
          },
        }),
      );
    });

    expect(screen.getByTestId("read-only").textContent).toBe("true");

    act(() => {
      screen.getByTestId("set-accent").click();
    });

    expect(screen.getByTestId("accent").textContent).toBe("#3b82f6");
    expect(settingsApiMocks.setAppSetting).not.toHaveBeenCalled();
  });

  it("rolls back optimistic setting changes when persistence rejects", async () => {
    settingsApiMocks.setAppSetting.mockRejectedValue(
      new Error("Settings are read-only while remote access is running"),
    );

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-accent").click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("accent").textContent).toBe("#3b82f6");
    });
    expect(document.documentElement.style.getPropertyValue("--color-accent")).toBe("#3b82f6");
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("accent_color", "#ef4444");
  });

  it("accent color change applies CSS variable to documentElement", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-accent").click();
    });

    expect(document.documentElement.style.getPropertyValue("--color-accent")).toBe("#ef4444");
    expect(document.documentElement.style.getPropertyValue("--color-accent-hover")).toBeTruthy();
  });

  it("density change applies CSS class to documentElement", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-density").click();
    });

    expect(document.documentElement.classList.contains("density-compact")).toBe(true);
    expect(document.documentElement.classList.contains("density-comfortable")).toBe(false);
  });

  it("font size change applies CSS class to documentElement", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-font-size").click();
    });

    expect(screen.getByTestId("font-size").textContent).toBe("large");
    expect(document.documentElement.classList.contains("font-large")).toBe(true);
    expect(document.documentElement.classList.contains("font-small")).toBe(false);
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("font_size", "large");
  });

  it("reduce animations change applies CSS class to documentElement", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-reduce-animations").click();
    });

    expect(screen.getByTestId("reduce-animations").textContent).toBe("true");
    expect(document.documentElement.classList.contains("reduce-motion")).toBe(true);
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("reduce_animations", "true");
  });

  it("developer mode change persists to api and updates context", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-developer-mode").click();
    });

    expect(screen.getByTestId("developer-mode").textContent).toBe("true");
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("developer_mode", "true");
  });

  it("close-to-tray change persists and syncs to the desktop shell", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    act(() => {
      screen.getByTestId("set-close-to-tray").click();
    });

    expect(screen.getByTestId("close-to-tray").textContent).toBe("false");
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("close_to_tray", "false");
    await waitFor(() => {
      expect(desktopWindowMocks.setDesktopCloseToTray).toHaveBeenLastCalledWith(false);
    });
  });

  it("suppresses unhandled native context menus when developer mode is off", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
  });

  it("allows native context menus when developer mode is on", async () => {
    settingsApiMocks.getAllSettings.mockResolvedValue({ developer_mode: "true" });

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
      expect(screen.getByTestId("developer-mode").textContent).toBe("true");
    });

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
  });

  it("does not re-handle app context menus that already prevented default", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
        <button
          type="button"
          data-testid="app-menu"
          onContextMenu={(event) => event.preventDefault()}
        >
          App menu
        </button>
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    const menuTarget = screen.getByTestId("app-menu");
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    const preventDefault = vi.spyOn(event, "preventDefault");

    act(() => {
      fireEvent(menuTarget, event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("allows native context menus on editable controls when developer mode is off", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
        <input aria-label="Editable note" />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });

    const input = screen.getByRole("textbox", { name: "Editable note" });
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });

    act(() => {
      fireEvent(input, event);
    });

    expect(event.defaultPrevented).toBe(false);
  });
});
