import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { GeneralTab } from "../../../src/ui/views/settings/GeneralTab.js";
import { SettingsProvider } from "../../../src/ui/context/SettingsContext.js";

const settingsApiMocks = vi.hoisted(() => ({
  getAllSettings: vi.fn().mockResolvedValue({}),
  setAppSetting: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/ui/api/settings.js", () => settingsApiMocks);

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getAppSetting: vi.fn().mockResolvedValue(null),
    setAppSetting: vi.fn().mockResolvedValue(undefined),
  },
}));

// Mock themeManager (still needed by SettingsProvider indirectly)
vi.mock("../../../src/ui/themes/manager.js", () => ({
  themeManager: {
    getCurrent: vi.fn().mockReturnValue("system"),
    setTheme: vi.fn(),
    listThemes: vi.fn().mockReturnValue([
      { id: "light", name: "Light", type: "light" },
      { id: "dark", name: "Dark", type: "dark" },
    ]),
  },
}));

// Mock sounds utility
vi.mock("../../../src/utils/sounds.js", () => ({
  previewSound: vi.fn(),
}));

// Mock Notification API
const mockNotification = {
  permission: "default" as NotificationPermission,
  requestPermission: vi.fn().mockResolvedValue("granted"),
};
Object.defineProperty(window, "Notification", { value: mockNotification, writable: true });

function renderGeneralTab() {
  return render(
    <SettingsProvider>
      <GeneralTab />
    </SettingsProvider>,
  );
}

describe("GeneralTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settingsApiMocks.getAllSettings.mockResolvedValue({});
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

  it("renders only essential settings sections", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("Essentials")).toBeDefined();
    });
    expect(screen.getByText("Date & Time")).toBeDefined();
    expect(screen.getByText("Task Behavior")).toBeDefined();
    expect(screen.queryByText("Appearance")).toBeNull();
    expect(screen.queryByText("Notifications")).toBeNull();
    expect(screen.queryByText("Quick Capture")).toBeNull();
  });

  it("renders a labeled week start dropdown", async () => {
    renderGeneralTab();
    expect(await screen.findByRole("combobox", { name: "Week starts on" })).toBeDefined();
  });

  it("renders date format dropdown with preview", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("Date format")).toBeDefined();
    });
    const previews = screen.getAllByText(/e\.g\./);
    expect(previews.length).toBeGreaterThan(0);
  });

  it("renders time format segmented control", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByRole("group", { name: "Time format" })).toBeDefined();
    });
    expect(screen.getByRole("radio", { name: "12-hour" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "24-hour" })).not.toBeChecked();
  });

  it("time format control persists value", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("24-hour")).toBeDefined();
    });
    fireEvent.click(screen.getByText("24-hour"));
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("time_format", "24h");
  });

  it("renders default priority dropdown", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("Default priority")).toBeDefined();
    });
  });

  it("default priority dropdown persists value", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("Default priority")).toBeDefined();
    });
    const selects = screen.getAllByRole("combobox");
    const prioritySelect = selects.find((s) =>
      Array.from(s.querySelectorAll("option")).some((o) => o.textContent?.includes("Urgent")),
    );
    expect(prioritySelect).toBeDefined();
    fireEvent.change(prioritySelect!, { target: { value: "p2" } });
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("default_priority", "p2");
  });

  it("renders a labeled, stateful confirm delete checkbox", async () => {
    renderGeneralTab();
    const toggle = await screen.findByRole("checkbox", { name: "Confirm before deleting" });
    expect(toggle).toBeChecked();
  });

  it("confirm delete toggle persists value", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("Confirm before deleting")).toBeDefined();
    });
    const toggle = screen.getByRole("checkbox", { name: "Confirm before deleting" });
    fireEvent.click(toggle);
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("confirm_delete", "false");
  });

  it("renders start screen dropdown", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("Start screen")).toBeDefined();
    });
  });

  it("start screen dropdown persists value", async () => {
    renderGeneralTab();
    await waitFor(() => {
      expect(screen.getByText("Start screen")).toBeDefined();
    });
    const selects = screen.getAllByRole("combobox");
    const startSelect = selects.find((s) =>
      Array.from(s.querySelectorAll("option")).some((o) => o.textContent === "Today"),
    );
    expect(startSelect).toBeDefined();
    fireEvent.change(startSelect!, { target: { value: "today" } });
    expect(settingsApiMocks.setAppSetting).toHaveBeenCalledWith("start_view", "today");
  });
});
