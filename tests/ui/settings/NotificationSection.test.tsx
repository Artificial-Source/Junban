import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const settingsApiMocks = vi.hoisted(() => ({
  getAllSettings: vi.fn().mockResolvedValue({ notif_default_offset: "15" }),
  setAppSetting: vi.fn().mockResolvedValue(undefined),
}));
const notificationApiMocks = vi.hoisted(() => ({
  getAppSetting: vi.fn().mockResolvedValue(null),
  setAppSetting: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/ui/api/settings.js", () => settingsApiMocks);
vi.mock("../../../src/ui/api/index.js", () => ({ api: notificationApiMocks }));

import { SettingsProvider } from "../../../src/ui/context/SettingsContext.js";
import { NotificationSection } from "../../../src/ui/views/settings/general/NotificationSection.js";

Object.defineProperty(window, "Notification", {
  value: { permission: "granted", requestPermission: vi.fn().mockResolvedValue("granted") },
  writable: true,
});

describe("NotificationSection default reminder offset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsApiMocks.getAllSettings.mockResolvedValue({ notif_default_offset: "15" });
    notificationApiMocks.getAppSetting.mockResolvedValue(null);
  });

  it("uses the labeled settings-context value and persists only an allowed option", async () => {
    render(
      <SettingsProvider>
        <NotificationSection />
      </SettingsProvider>,
    );

    const select = await screen.findByLabelText("Default reminder offset");
    await waitFor(() => expect(select).toHaveValue("15"));
    expect([...select.querySelectorAll("option")].map((option) => option.value)).toEqual([
      "0",
      "5",
      "15",
      "30",
      "60",
    ]);

    fireEvent.change(select, { target: { value: "60" } });
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("notif_default_offset", "60");
  });
});
