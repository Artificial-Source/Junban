import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("lucide-react", () => ({
  BarChart3: (props: any) => <svg data-testid="bar-chart-icon" {...props} />,
  CalendarDays: (props: any) => <svg data-testid="calendar-days-icon" {...props} />,
  CheckCircle2: (props: any) => <svg data-testid="check-circle-icon" {...props} />,
  Columns3: (props: any) => <svg data-testid="columns-icon" {...props} />,
  Compass: (props: any) => <svg data-testid="compass-icon" {...props} />,
  Download: (props: any) => <svg data-testid="download-icon" {...props} />,
  Lightbulb: (props: any) => <svg data-testid="lightbulb-icon" {...props} />,
  Lock: (props: any) => <svg data-testid="lock-icon" {...props} />,
  List: (props: any) => <svg data-testid="list-icon" {...props} />,
  Trash2: (props: any) => <svg data-testid="trash-icon" {...props} />,
  Loader2: (props: any) => <svg data-testid="loader-icon" {...props} />,
  ChevronDown: (props: any) => <svg data-testid="chevron-down" {...props} />,
  ChevronUp: (props: any) => <svg data-testid="chevron-up" {...props} />,
  ExternalLink: (props: any) => <svg data-testid="external-link" {...props} />,
  Play: (props: any) => <svg data-testid="play-icon" {...props} />,
  Puzzle: (props: any) => <svg data-testid="puzzle-icon" {...props} />,
  Shield: (props: any) => <svg data-testid="shield-icon" {...props} />,
  Target: (props: any) => <svg data-testid="target-icon" {...props} />,
  Timer: (props: any) => <svg data-testid="timer-icon" {...props} />,
  XCircle: (props: any) => <svg data-testid="x-circle-icon" {...props} />,
  Zap: (props: any) => <svg data-testid="zap-icon" {...props} />,
}));

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getPluginSettings: vi.fn().mockResolvedValue({}),
    updatePluginSetting: vi.fn().mockResolvedValue(undefined),
  },
}));

import { PluginCard } from "../../../src/ui/components/PluginCard.js";
import type { PluginInfo } from "../../../src/ui/api/index.js";

const settingsPlugin: PluginInfo = {
  id: "pomodoro",
  name: "Pomodoro Timer",
  description: "Focus timer with breaks",
  author: "ASF",
  version: "1.0.0",
  enabled: true,
  builtin: true,
  permissions: [],
  settings: [],
} as any;

describe("PluginCard — settings mode", () => {
  it("renders plugin name and description", () => {
    render(
      <PluginCard
        mode="settings"
        plugin={settingsPlugin}
        expanded={false}
        onToggleExpand={vi.fn()}
      />,
    );
    expect(screen.getByText("Pomodoro Timer")).toBeDefined();
    expect(screen.getByText("Focus timer with breaks")).toBeDefined();
  });

  it("renders Built-in badge for built-in plugins", () => {
    render(
      <PluginCard
        mode="settings"
        plugin={settingsPlugin}
        expanded={false}
        onToggleExpand={vi.fn()}
      />,
    );
    expect(screen.getByText("Built-in")).toBeDefined();
  });

  it("renders Active badge when enabled", () => {
    render(
      <PluginCard
        mode="settings"
        plugin={settingsPlugin}
        expanded={false}
        onToggleExpand={vi.fn()}
      />,
    );
    expect(screen.getByText("Active")).toBeDefined();
  });

  it("renders Inactive badge when disabled", () => {
    const disabled = { ...settingsPlugin, enabled: false };
    render(
      <PluginCard mode="settings" plugin={disabled} expanded={false} onToggleExpand={vi.fn()} />,
    );
    expect(screen.getByText("Inactive")).toBeDefined();
  });

  it("renders a named, checked toggle for a built-in plugin", () => {
    render(
      <PluginCard
        mode="settings"
        plugin={settingsPlugin}
        expanded={false}
        onToggleExpand={vi.fn()}
        onToggle={vi.fn()}
      />,
    );

    expect(screen.getByRole("checkbox", { name: "Pomodoro Timer" })).toBeChecked();
  });

  it("calls onToggle when the native checkbox is activated", () => {
    const onToggle = vi.fn();
    render(
      <PluginCard
        mode="settings"
        plugin={settingsPlugin}
        expanded={false}
        onToggleExpand={vi.fn()}
        onToggle={onToggle}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "Pomodoro Timer" }));
    expect(onToggle).toHaveBeenCalled();
  });

  it("renders version info", () => {
    render(
      <PluginCard
        mode="settings"
        plugin={settingsPlugin}
        expanded={false}
        onToggleExpand={vi.fn()}
      />,
    );
    expect(screen.getByText("v1.0.0")).toBeDefined();
  });

  it("calls onToggleExpand when expand button is clicked", () => {
    const onToggleExpand = vi.fn();
    render(
      <PluginCard
        mode="settings"
        plugin={settingsPlugin}
        expanded={false}
        onToggleExpand={onToggleExpand}
      />,
    );
    const expandBtn = screen.getByRole("button", { name: "Expand Pomodoro Timer" });
    expect(expandBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expandBtn);
    expect(onToggleExpand).toHaveBeenCalled();
  });

  it("uses native labels and checked state for plugin-defined controls", async () => {
    const pluginWithSettings = {
      ...settingsPlugin,
      settings: [
        { id: "enabled", name: "Automatic sessions", type: "boolean", default: true },
        {
          id: "duration",
          name: "Session duration",
          type: "number",
          default: 25,
          min: 5,
          max: 120,
        },
      ],
    } as PluginInfo;

    render(
      <PluginCard mode="settings" plugin={pluginWithSettings} expanded onToggleExpand={vi.fn()} />,
    );

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Automatic sessions" })).toBeChecked(),
    );
    expect(screen.getByRole("spinbutton", { name: "Session duration" })).toHaveValue(25);
  });

  it("actually disables restricted community plugin controls", async () => {
    const communityPlugin = {
      ...settingsPlugin,
      id: "community-timer",
      name: "Community Timer",
      builtin: false,
      settings: [{ id: "enabled", name: "Automatic sessions", type: "boolean", default: true }],
    } as PluginInfo;

    render(
      <PluginCard
        mode="settings"
        plugin={communityPlugin}
        expanded
        isRestricted
        onToggleExpand={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Automatic sessions" })).toBeDisabled(),
    );
    expect(screen.getByRole("button", { name: "Collapse Community Timer" })).toBeDisabled();
  });
});
