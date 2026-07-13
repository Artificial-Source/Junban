import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tauri: true,
  settings: {
    notif_browser: "false",
    notif_toast: "true",
    notif_default_offset: "0",
  },
  updateSetting: vi.fn(),
  getStatus: vi.fn(),
  requestPermission: vi.fn(),
}));

vi.mock("../../../src/utils/tauri.js", () => ({ isTauri: () => state.tauri }));
vi.mock("../../../src/utils/diagnostics.js", () => ({ recordDiagnostic: vi.fn() }));
vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: state.settings,
    loaded: true,
    updateSetting: state.updateSetting,
  }),
}));
vi.mock("../../../src/ui/native-reminders.js", () => ({
  getNativeNotificationStatus: (...args: unknown[]) => state.getStatus(...args),
  requestNativeNotificationPermission: (...args: unknown[]) => state.requestPermission(...args),
}));

import { NotificationSection } from "../../../src/ui/views/settings/general/NotificationSection.js";

const granted = {
  available: true,
  permission: "granted",
  externalSuppressionDetectable: false,
  windowsInstalledAppRequired: true,
};

describe("NotificationSection", () => {
  beforeEach(() => {
    state.tauri = true;
    state.settings.notif_browser = "false";
    state.settings.notif_toast = "true";
    state.settings.notif_default_offset = "0";
    state.updateSetting.mockReset();
    state.getStatus.mockReset().mockResolvedValue(granted);
    state.requestPermission.mockReset().mockResolvedValue(granted);
  });

  it("uses native status and labels desktop limitations honestly", async () => {
    render(<NotificationSection />);

    expect(screen.getByText("Desktop system notifications")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Permission status: granted/)).toBeInTheDocument());
    expect(screen.getByText(/cannot detect Focus, Do Not Disturb/)).toBeInTheDocument();
    expect(screen.getByText(/install Junban before relying/)).toBeInTheDocument();
    expect(screen.getByText(/native 30-second heartbeat/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Enable desktop system notifications" }));
    await waitFor(() => expect(state.updateSetting).toHaveBeenCalledWith("notif_browser", "true"));
  });

  it("reports unavailable native permission without enabling false success", async () => {
    state.getStatus.mockRejectedValueOnce(new Error("bridge missing"));
    state.requestPermission.mockRejectedValueOnce(new Error("bridge missing"));
    render(<NotificationSection />);

    await waitFor(() =>
      expect(screen.getByText(/Desktop notification status is unavailable/)).toBeInTheDocument(),
    );
    expect(
      screen.getByRole("button", { name: "Enable desktop system notifications" }),
    ).toBeDisabled();
    expect(state.updateSetting).not.toHaveBeenCalledWith("notif_browser", "true");
  });

  it("uses the labeled context offset and persists an allowed option", () => {
    state.settings.notif_default_offset = "15";
    render(<NotificationSection />);

    const select = screen.getByLabelText("Default reminder offset");
    expect(select).toHaveValue("15");
    expect([...select.querySelectorAll("option")].map((option) => option.value)).toEqual([
      "0",
      "5",
      "15",
      "30",
      "60",
    ]);

    fireEvent.change(select, { target: { value: "60" } });
    expect(state.updateSetting).toHaveBeenCalledWith("notif_default_offset", "60");
  });
});
