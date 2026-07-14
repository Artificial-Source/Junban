import { useState } from "react";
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function TestConsumer() {
  const [returnedDensity, setReturnedDensity] = useState("none");
  const [writeOutcome, setWriteOutcome] = useState("none");
  const {
    settings,
    authoritativeSettings,
    loaded,
    hydrationStatus,
    updateSetting,
    retrySetting,
    refreshSettings,
  } = useGeneralSettings();
  return (
    <div>
      <span data-testid="loaded">{String(loaded)}</span>
      <span data-testid="hydration-status">{hydrationStatus}</span>
      <span data-testid="authoritative">{String(authoritativeSettings !== null)}</span>
      <span data-testid="authoritative-density">
        {authoritativeSettings?.density ?? "unavailable"}
      </span>
      <span data-testid="accent">{settings.accent_color}</span>
      <span data-testid="density">{settings.density}</span>
      <span data-testid="returned-density">{returnedDensity}</span>
      <span data-testid="write-outcome">{writeOutcome}</span>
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
      <button
        data-testid="set-density"
        onClick={() =>
          void updateSetting("density", "compact").then((outcome) =>
            setWriteOutcome(outcome.ok ? "acknowledged" : "failed"),
          )
        }
      >
        Set density
      </button>
      <button
        data-testid="set-density-comfortable"
        onClick={() => void updateSetting("density", "comfortable")}
      >
        Set comfortable density
      </button>
      <button data-testid="retry-density" onClick={() => void retrySetting("density")}>
        Retry density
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
        data-testid="refresh"
        onClick={() =>
          void refreshSettings()
            .then((snapshot) => setReturnedDensity(snapshot.density))
            .catch(() => undefined)
        }
      >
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
    for (const token of [
      "--color-accent-hover",
      "--color-accent-action",
      "--color-accent-action-hover",
      "--color-accent-foreground",
      "--color-accent-foreground-hover",
      "--color-focus",
      "--color-on-accent-action",
    ]) {
      document.documentElement.style.removeProperty(token);
    }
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
    const retry = deferred<Record<string, string>>();
    settingsApiMocks.getAllSettings
      .mockRejectedValueOnce(new Error("settings backend offline"))
      .mockImplementationOnce(() => retry.promise);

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

    const retryButton = screen.getByRole("button", { name: "Retry settings" });
    retryButton.focus();
    act(() => retryButton.click());
    await waitFor(() => expect(retryButton).toBeDisabled());
    expect(retryButton).toHaveFocus();
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");

    await act(async () => retry.resolve({ notif_browser: "true", notif_toast: "false" }));
    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("authoritative")).toHaveTextContent("true");
    expect(screen.getByTestId("notif-browser")).toHaveTextContent("true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(document.body).not.toHaveFocus());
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
    expect(document.documentElement.style.getPropertyValue("--color-accent")).toBe("#ef4444");
    for (const token of [
      "--color-accent-hover",
      "--color-accent-action",
      "--color-accent-action-hover",
      "--color-accent-foreground",
      "--color-accent-foreground-hover",
      "--color-focus",
      "--color-on-accent-action",
    ]) {
      expect(document.documentElement.style.getPropertyValue(token), token).toBe("");
    }
    await waitFor(() =>
      expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("accent_color", "#ef4444"),
    );
  });

  it("returns a failed outcome, keeps delivery authority unchanged, and retries the exact value", async () => {
    settingsApiMocks.setAppSetting.mockRejectedValueOnce(new Error("settings backend offline"));

    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready"));

    act(() => screen.getByTestId("set-density").click());
    expect(screen.getByTestId("density")).toHaveTextContent("compact");

    await waitFor(() => expect(screen.getByTestId("write-outcome")).toHaveTextContent("failed"));
    expect(screen.getByTestId("authoritative-density")).toHaveTextContent("default");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save density");

    settingsApiMocks.setAppSetting.mockResolvedValueOnce(undefined);
    act(() => screen.getByRole("button", { name: "Retry" }).click());

    await waitFor(() =>
      expect(screen.getByTestId("authoritative-density")).toHaveTextContent("compact"),
    );
    expect(settingsApiMocks.setAppSetting).toHaveBeenNthCalledWith(2, "density", "compact");
    expect(screen.queryByText("Could not save density.")).not.toBeInTheDocument();
  });

  it("serializes local writes so an older acknowledgement cannot overwrite a newer value", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready"));

    const firstWrite = deferred<void>();
    const secondWrite = deferred<void>();
    settingsApiMocks.setAppSetting.mockReset();
    settingsApiMocks.setAppSetting
      .mockImplementationOnce(() => firstWrite.promise)
      .mockImplementationOnce(() => secondWrite.promise);

    act(() => {
      screen.getByTestId("set-density").click();
      screen.getByTestId("set-density-comfortable").click();
    });
    expect(screen.getByTestId("density")).toHaveTextContent("comfortable");
    await waitFor(() => expect(settingsApiMocks.setAppSetting).toHaveBeenCalledTimes(1));
    expect(settingsApiMocks.setAppSetting).toHaveBeenNthCalledWith(1, "density", "compact");

    await act(async () => firstWrite.resolve());
    await waitFor(() => expect(settingsApiMocks.setAppSetting).toHaveBeenCalledTimes(2));
    expect(settingsApiMocks.setAppSetting).toHaveBeenNthCalledWith(2, "density", "comfortable");
    await act(async () => secondWrite.resolve());
    await waitFor(() =>
      expect(screen.getByTestId("authoritative-density")).toHaveTextContent("comfortable"),
    );
  });

  it("does not surface an older rejected write after a newer queued value succeeds", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready"));

    const firstWrite = deferred<void>();
    const secondWrite = deferred<void>();
    settingsApiMocks.setAppSetting.mockReset();
    settingsApiMocks.setAppSetting
      .mockImplementationOnce(() => firstWrite.promise)
      .mockImplementationOnce(() => secondWrite.promise);

    act(() => {
      screen.getByTestId("set-density").click();
      screen.getByTestId("set-density-comfortable").click();
    });
    await waitFor(() => expect(settingsApiMocks.setAppSetting).toHaveBeenCalledTimes(1));

    await act(async () => firstWrite.reject(new Error("older write failed")));
    await waitFor(() => expect(settingsApiMocks.setAppSetting).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Could not save density.")).not.toBeInTheDocument();
    expect(screen.getByText("Saving density.")).toBeInTheDocument();

    await act(async () => secondWrite.resolve());
    await waitFor(() =>
      expect(screen.getByTestId("authoritative-density")).toHaveTextContent("comfortable"),
    );
    expect(screen.queryByText("Saving density.")).not.toBeInTheDocument();
  });

  it("ignores an older hydration response that resolves after a newer refresh", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready"));

    const older = deferred<Record<string, string>>();
    const newer = deferred<Record<string, string>>();
    settingsApiMocks.getAllSettings
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);
    act(() => {
      screen.getByTestId("refresh").click();
      screen.getByTestId("refresh").click();
    });
    await waitFor(() => expect(settingsApiMocks.getAllSettings).toHaveBeenCalledTimes(3));

    await act(async () => newer.resolve({ density: "comfortable" }));
    await waitFor(() => expect(screen.getByTestId("density")).toHaveTextContent("comfortable"));
    expect(screen.getByTestId("returned-density")).toHaveTextContent("comfortable");
    await act(async () => older.resolve({ density: "compact" }));
    expect(screen.getByTestId("density")).toHaveTextContent("comfortable");
    expect(screen.getByTestId("authoritative-density")).toHaveTextContent("comfortable");
  });

  it("refetches when a delayed refresh races a newer acknowledged write", async () => {
    render(
      <SettingsProvider>
        <TestConsumer />
      </SettingsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("hydration-status")).toHaveTextContent("ready"));

    const staleRefresh = deferred<Record<string, string>>();
    settingsApiMocks.getAllSettings
      .mockImplementationOnce(() => staleRefresh.promise)
      .mockResolvedValueOnce({ density: "compact" });
    settingsApiMocks.setAppSetting.mockResolvedValue(undefined);

    act(() => screen.getByTestId("refresh").click());
    await waitFor(() => expect(settingsApiMocks.getAllSettings).toHaveBeenCalledTimes(2));
    act(() => screen.getByTestId("set-density").click());
    await waitFor(() =>
      expect(screen.getByTestId("authoritative-density")).toHaveTextContent("compact"),
    );

    await act(async () => staleRefresh.resolve({ density: "comfortable" }));
    await waitFor(() => expect(settingsApiMocks.getAllSettings).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId("density")).toHaveTextContent("compact");
    expect(screen.getByTestId("authoritative-density")).toHaveTextContent("compact");
  });

  it("accent color change applies only the raw CSS variable to documentElement", async () => {
    document.documentElement.style.setProperty("--color-accent-hover", "#ff0000");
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
    expect(document.documentElement.style.getPropertyValue("--color-accent-hover")).toBe("");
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
    await waitFor(() =>
      expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("font_size", "large"),
    );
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
    await waitFor(() =>
      expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("reduce_animations", "true"),
    );
  });
});
