import { useEffect, useRef, useState, type MouseEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const viewport = vi.hoisted(() => ({ mobile: false }));

vi.mock("../../../src/ui/hooks/useIsMobile.js", () => ({
  useIsMobile: () => viewport.mobile,
}));

vi.mock("../../../src/utils/perf.js", () => ({
  markPerf: vi.fn(),
  endNamedPerfSpan: vi.fn(),
}));

vi.mock("../../../src/ui/views/settings/GeneralTab.js", () => ({
  GeneralTab: () => <button type="button">General control</button>,
}));
vi.mock("../../../src/ui/views/settings/AppearanceTab.js", () => ({
  AppearanceTab: () => <button type="button">Appearance control</button>,
}));
vi.mock("../../../src/ui/views/settings/FeaturesTab.js", () => ({
  FeaturesTab: () => <button type="button">Advanced control</button>,
}));
vi.mock("../../../src/ui/views/settings/AITab.js", () => ({
  AITab: () => <button type="button">AI control</button>,
}));
vi.mock("../../../src/ui/views/settings/VoiceTab.js", () => ({
  VoiceTab: () => <button type="button">Voice control</button>,
}));
vi.mock("../../../src/ui/views/settings/PluginsTab.js", () => ({
  PluginsTab: () => <button type="button">Extensions control</button>,
}));
vi.mock("../../../src/ui/views/settings/TemplatesTab.js", () => ({
  TemplatesTab: () => <button type="button">Templates control</button>,
}));
vi.mock("../../../src/ui/views/settings/KeyboardTab.js", () => ({
  KeyboardTab: () => <button type="button">Keyboard control</button>,
}));
vi.mock("../../../src/ui/views/settings/DataTab.js", () => ({
  DataTab: ({
    initialFocus,
    onInitialFocusApplied,
  }: {
    initialFocus?: "server-connection";
    onInitialFocusApplied?: () => void;
  }) => {
    const remoteServerRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      if (initialFocus !== "server-connection" || !remoteServerRef.current) return;
      const remoteServer = remoteServerRef.current;
      queueMicrotask(() => {
        remoteServer.focus();
        onInitialFocusApplied?.();
      });
    }, [initialFocus, onInitialFocusApplied]);

    return (
      <>
        <input ref={remoteServerRef} type="radio" aria-label="Remote server" />
        <input aria-label="Access token" />
      </>
    );
  },
}));
vi.mock("../../../src/ui/views/settings/AboutTab.js", () => ({
  AboutTab: () => <button type="button">About control</button>,
}));

import { Settings } from "../../../src/ui/views/Settings.js";

function SettingsHarness() {
  const [open, setOpen] = useState(false);
  const [returnFocusTarget, setReturnFocusTarget] = useState<HTMLElement | null>(null);

  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          setReturnFocusTarget(event.currentTarget);
          setOpen(true);
        }}
      >
        Open settings
      </button>
      {open && <Settings onClose={() => setOpen(false)} returnFocusTarget={returnFocusTarget} />}
    </>
  );
}

function SettingsFocusHarness() {
  const [open, setOpen] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [returnFocusTarget, setReturnFocusTarget] = useState<HTMLElement | null>(null);

  const openSettings = (event: MouseEvent<HTMLButtonElement>, withRecoveryFocus: boolean) => {
    setReturnFocusTarget(event.currentTarget);
    setRecovery(withRecoveryFocus);
    setOpen(true);
  };

  return (
    <>
      <button type="button" onClick={(event) => openSettings(event, true)}>
        Open recovery settings
      </button>
      <button type="button" onClick={(event) => openSettings(event, false)}>
        Open normal settings
      </button>
      {open && (
        <Settings
          activeTab="data"
          initialFocus={recovery ? "server-connection" : undefined}
          onClose={() => setOpen(false)}
          returnFocusTarget={returnFocusTarget}
        />
      )}
    </>
  );
}

describe("Settings modal contract", () => {
  beforeEach(() => {
    viewport.mobile = false;
  });

  it("owns one named desktop dialog, isolates the background, traps focus, and restores it", async () => {
    const user = userEvent.setup();
    const { container } = render(<SettingsHarness />);
    const trigger = screen.getByRole("button", { name: "Open settings" });

    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    const close = screen.getByRole("button", { name: "Close settings" });

    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(close).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-hidden", "true");
    expect(trigger.inert).toBe(true);

    trigger.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(trigger).not.toHaveAttribute("aria-hidden");
    expect(trigger.inert).not.toBe(true);
    expect(container).toBeInTheDocument();
  });

  it("closes on the backdrop and restores the opener", async () => {
    const user = userEvent.setup();
    render(<SettingsHarness />);
    const trigger = screen.getByRole("button", { name: "Open settings" });

    await user.click(trigger);
    const backdrop = await screen.findByTestId("settings-backdrop");
    fireEvent.click(backdrop);

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("hands one-shot recovery focus to lazily rendered Data settings inside the modal", async () => {
    render(<Settings activeTab="data" initialFocus="server-connection" onClose={vi.fn()} />);

    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    const remoteServer = await screen.findByRole("radio", { name: "Remote server" });
    await waitFor(() => expect(remoteServer).toHaveFocus());
    expect(dialog).toContainElement(document.activeElement);

    fireEvent.click(screen.getByRole("button", { name: "Essentials" }));
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    await waitFor(() => expect(remoteServer).not.toHaveFocus());
  });

  it("resets recovery focus after close so a later normal Data Settings session keeps Close focus", async () => {
    const user = userEvent.setup();
    render(<SettingsFocusHarness />);

    await user.click(screen.getByRole("button", { name: "Open recovery settings" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Remote server" })).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Open normal settings" }));
    expect(await screen.findByRole("button", { name: "Close settings" })).toHaveFocus();
  });

  it("uses the same modal owner and initial-focus contract on mobile", async () => {
    viewport.mobile = true;
    const user = userEvent.setup();
    render(<SettingsHarness />);

    await user.click(screen.getByRole("button", { name: "Open settings" }));
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("button", { name: "Close settings" })).toHaveFocus();

    const origin = screen.getByRole("button", { name: "Essentials", exact: true });
    await user.click(origin);
    expect(screen.getByRole("dialog", { name: "Essentials" })).toBe(dialog);
    const back = screen.getByRole("button", { name: "Back to settings" });
    expect(back).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Essentials settings opened");

    await user.click(back);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBe(dialog);
    const restoredOrigin = screen.getByRole("button", { name: "Essentials", exact: true });
    expect(restoredOrigin).toHaveFocus();

    await user.click(restoredOrigin);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Open settings" })).toHaveFocus();
  });
});
