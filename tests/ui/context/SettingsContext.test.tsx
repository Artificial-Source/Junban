import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";

const settingsApiMocks = vi.hoisted(() => ({
  getAllSettings: vi.fn().mockResolvedValue({}),
  setAppSetting: vi.fn().mockResolvedValue(undefined),
  diagnostic: vi.fn(),
}));

vi.mock("../../../src/ui/api/settings.js", () => settingsApiMocks);
vi.mock("../../../src/utils/diagnostics.js", () => ({
  recordDiagnostic: (...args: unknown[]) => settingsApiMocks.diagnostic(...args),
}));

import { SettingsProvider, useGeneralSettings } from "../../../src/ui/context/SettingsContext.js";

function TestConsumer() {
  const {
    settings,
    authoritativeSettings,
    loaded,
    hydrationStatus,
    updateSetting,
    refreshSettings,
  } = useGeneralSettings();
  return (
    <div>
      <span data-testid="loaded">{String(loaded)}</span>
      <span data-testid="hydration-status">{hydrationStatus}</span>
      <span data-testid="authoritative">{String(authoritativeSettings !== null)}</span>
      <span data-testid="accent">{settings.accent_color}</span>
      <span data-testid="density">{settings.density}</span>
      <span data-testid="font-size">{settings.font_size}</span>
      <span data-testid="reduce-animations">{settings.reduce_animations}</span>
      <span data-testid="date-format">{settings.date_format}</span>
      <span data-testid="time-format">{settings.time_format}</span>
      <span data-testid="default-priority">{settings.default_priority}</span>
      <span data-testid="confirm-delete">{settings.confirm_delete}</span>
      <span data-testid="notification-offset">{settings.notif_default_offset}</span>
      <span data-testid="start-view">{settings.start_view}</span>
      <span data-testid="week-start">{settings.week_start}</span>
      <span data-testid="notif-browser">{settings.notif_browser}</span>
      <span data-testid="notif-toast">{settings.notif_toast}</span>
      <span data-testid="notif-offset">{settings.notif_default_offset}</span>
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
      <button data-testid="refresh" onClick={() => void refreshSettings()}>
        Refresh
      </button>
    </div>
  );
}

describe("SettingsContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsApiMocks.getAllSettings.mockResolvedValue({});
    settingsApiMocks.setAppSetting.mockResolvedValue(undefined);
    settingsApiMocks.diagnostic.mockReset();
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
    expect(screen.getByTestId("notification-offset").textContent).toBe("0");
    expect(screen.getByTestId("start-view").textContent).toBe("inbox");
    expect(screen.getByTestId("week-start").textContent).toBe("sunday");
    expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready");
    expect(screen.getByTestId("authoritative")).toHaveTextContent("true");
  });

  it("renders defaults but withholds authority after failure, then activates on accessible retry", async () => {
    settingsApiMocks.getAllSettings
      .mockRejectedValueOnce(new Error("settings backend offline"))
      .mockResolvedValueOnce({ notif_browser: "true", notif_toast: "false" });

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("error"));
    expect(screen.getByTestId("loaded")).toHaveTextContent("true");
    expect(screen.getByTestId("authoritative")).toHaveTextContent("false");
    expect(screen.getByTestId("notif-browser")).toHaveTextContent("false");
    expect(screen.getByRole("alert")).toHaveTextContent("reminder delivery is paused");
    expect(settingsApiMocks.diagnostic).toHaveBeenCalledWith(
      "settings",
      expect.stringContaining("reminder delivery is paused"),
      { error: "settings backend offline" },
      "warn",
    );

    act(() => screen.getByRole("button", { name: "Retry settings" }).click());
    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("authoritative")).toHaveTextContent("true");
    expect(screen.getByTestId("notif-browser")).toHaveTextContent("true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("loads settings from api on mount", async () => {
    settingsApiMocks.getAllSettings.mockResolvedValue({
      accent_color: "#ef4444",
      density: "compact",
      notif_default_offset: "30",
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
    expect(screen.getByTestId("notification-offset").textContent).toBe("30");
    expect(screen.getByTestId("start-view").textContent).toBe("today");
  });

  it("rejects malformed persisted notification settings", async () => {
    settingsApiMocks.getAllSettings.mockResolvedValue({
      notif_browser: "yes",
      notif_toast: "1",
      notif_default_offset: "999",
    });

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("loaded").textContent).toBe("true"));
    expect(screen.getByTestId("notif-browser").textContent).toBe("false");
    expect(screen.getByTestId("notif-toast").textContent).toBe("true");
    expect(screen.getByTestId("notif-offset").textContent).toBe("0");
  });

  it("normalizes an unsupported stored reminder offset", async () => {
    settingsApiMocks.getAllSettings.mockResolvedValue({ notif_default_offset: "45" });

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("loaded").textContent).toBe("true");
    });
    expect(screen.getByTestId("notification-offset").textContent).toBe("0");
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
});
