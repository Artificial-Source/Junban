// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppSettingsResponse } from "../../api/client";
import { AppearanceTab } from "./AppearanceTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const label = "Smoother scrolling (uses more memory)";
const saveSettings = vi.fn();
let settings: Partial<AppSettingsResponse>;
let platform: "linux" | "windows" | "macos" | undefined;

vi.mock("../../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    settings,
    settingsLoading: false,
    settingsError: null,
    refreshSettings: vi.fn(),
    saveSettings,
  }),
}));
vi.mock("../../desktop/DesktopStatus", () => ({
  useDesktopStatus: () => ({ status: platform && { platform } }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  saveSettings.mockReset().mockResolvedValue(undefined);
  settings = {
    appearance: {
      theme: "light",
      accent: "#3b82f6",
      density: "default",
      font_size: "medium",
      font_family: "outfit",
      reduced_motion: false,
    },
    smooth_scrolling: false,
  };
  platform = "linux";
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = () => act(async () => root.render(<AppearanceTab />));
function toggle() {
  const row = Array.from(container.querySelectorAll("label")).find(
    (el) => el.textContent === label,
  );
  return row && container.querySelector<HTMLInputElement>(`#${CSS.escape(row.htmlFor)}`);
}

it("saves the smoother-scrolling choice on Linux desktop", async () => {
  await render();
  expect(container.textContent).toContain("Applies the next time Junban starts");
  expect(toggle()?.checked).toBe(false);
  await act(async () => toggle()!.click());
  expect(saveSettings).toHaveBeenCalledWith({ smooth_scrolling: true });
});

it("shows the saved choice as on and turns it off again", async () => {
  settings.smooth_scrolling = true;
  await render();
  expect(toggle()?.checked).toBe(true);
  await act(async () => toggle()!.click());
  expect(saveSettings).toHaveBeenCalledWith({ smooth_scrolling: false });
});

it.each(["windows", "macos", undefined] as const)("hides the choice on %s", async (value) => {
  platform = value;
  await render();
  expect(container.textContent).not.toContain(label);
});
