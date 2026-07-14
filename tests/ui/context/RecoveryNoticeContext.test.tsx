import { useRef, useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const recoveryMocks = vi.hoisted(() => ({
  getAllSettings: vi.fn().mockResolvedValue({}),
  setAppSetting: vi.fn().mockResolvedValue(undefined),
  durabilityRetry: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/ui/api/settings.js", () => ({
  getAllSettings: (...args: unknown[]) => recoveryMocks.getAllSettings(...args),
  setAppSetting: (...args: unknown[]) => recoveryMocks.setAppSetting(...args),
}));

vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getServices: vi.fn(),
  requestApplicationShutdown: vi.fn(),
}));

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => false,
}));

vi.mock("../../../src/ui/native-lifecycle.js", () => ({
  installNativeLifecycle: vi.fn().mockResolvedValue(undefined),
}));

import { ApplicationLifecycleProvider } from "../../../src/ui/context/ApplicationLifecycleContext.js";
import { RecoveryNoticeProvider } from "../../../src/ui/context/RecoveryNoticeContext.js";
import { SettingsProvider, useGeneralSettings } from "../../../src/ui/context/SettingsContext.js";
import { useFocusTrap } from "../../../src/ui/hooks/useFocusTrap.js";

function SettingsFailureControl() {
  const { updateSetting } = useGeneralSettings();
  return (
    <button type="button" data-autofocus onClick={() => void updateSetting("density", "compact")}>
      Save density
    </button>
  );
}

function SettingsFailureHarness() {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);
  return (
    <RecoveryNoticeProvider>
      <SettingsProvider>
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Settings">
          <SettingsFailureControl />
        </div>
      </SettingsProvider>
    </RecoveryNoticeProvider>
  );
}

function FocusedModal({ nested = false }: { nested?: boolean }) {
  const parentRef = useRef<HTMLDivElement>(null);
  const childRef = useRef<HTMLDivElement>(null);
  const [childOpen, setChildOpen] = useState(false);
  useFocusTrap(parentRef, true);
  useFocusTrap(childRef, childOpen);

  return (
    <div ref={parentRef} role="dialog" aria-modal="true" aria-label="Other modal">
      <button type="button" data-autofocus onClick={() => setChildOpen(true)}>
        Open nested modal
      </button>
      {nested && childOpen && (
        <div ref={childRef} role="dialog" aria-modal="true" aria-label="Nested modal">
          <button type="button" data-autofocus onClick={() => setChildOpen(false)}>
            Close nested modal
          </button>
        </div>
      )}
    </div>
  );
}

function dispatchDurabilityFailure() {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("junban:lifecycle-error", {
        detail: {
          message: "The change is pending on disk.",
          retry: recoveryMocks.durabilityRetry,
        },
      }),
    );
  });
}

describe("recovery notice focus ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recoveryMocks.getAllSettings.mockResolvedValue({});
    recoveryMocks.setAppSetting.mockResolvedValue(undefined);
    recoveryMocks.durabilityRetry.mockResolvedValue(undefined);
  });

  it("keeps a forced Settings write retry inside the Settings keyboard scope", async () => {
    recoveryMocks.setAppSetting.mockRejectedValueOnce(new Error("settings write failed"));
    const user = userEvent.setup();
    render(<SettingsFailureHarness />);
    await waitFor(() => expect(recoveryMocks.getAllSettings).toHaveBeenCalled());

    const dialog = screen.getByRole("dialog", { name: "Settings" });
    await user.click(screen.getByRole("button", { name: "Save density" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(dialog).toContainElement(screen.getByRole("alert"));
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    screen.getByRole("button", { name: "Save density" }).focus();
    await user.tab();
    expect(retry).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("keeps lifecycle Retry and Dismiss keyboard-reachable inside another modal", async () => {
    const user = userEvent.setup();
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <FocusedModal />
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const dialog = screen.getByRole("dialog", { name: "Other modal" });
    await waitFor(() => expect(dialog).toContainElement(screen.getByRole("alert")));
    screen.getByRole("button", { name: "Open nested modal" }).focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Retry save" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Dismiss" })).toHaveFocus();
  });

  it("moves one alert to the topmost nested modal and restores nested focus", async () => {
    const user = userEvent.setup();
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <FocusedModal nested />
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const parent = screen.getByRole("dialog", { name: "Other modal" });
    const originalAlert = screen.getByRole("alert");
    await waitFor(() => expect(parent).toContainElement(originalAlert));
    const opener = screen.getByRole("button", { name: "Open nested modal" });
    await user.click(opener);

    const nested = screen.getByRole("dialog", { name: "Nested modal" });
    await waitFor(() => expect(nested).toContainElement(originalAlert));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Close nested modal" }));

    await waitFor(() => expect(parent).toContainElement(originalAlert));
    expect(opener).toHaveFocus();
  });

  it("renders the same recovery alert globally when no modal is active", async () => {
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <div>Application</div>
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const alert = await screen.findByRole("alert");
    expect(alert.closest('[role="dialog"]')).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});
