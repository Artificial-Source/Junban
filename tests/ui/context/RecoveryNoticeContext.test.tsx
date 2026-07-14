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
import { ConfirmDialog } from "../../../src/ui/components/ConfirmDialog.js";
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

function FocusedModal({
  nested = false,
  label = "Task details",
}: {
  nested?: boolean;
  label?: string;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const childRef = useRef<HTMLDivElement>(null);
  const [childOpen, setChildOpen] = useState(false);
  useFocusTrap(parentRef, true);
  useFocusTrap(childRef, childOpen);

  return (
    <div role="dialog" aria-modal="true" aria-label={label}>
      <div ref={parentRef} data-testid="task-detail-trap">
        <button type="button" data-autofocus onClick={() => setChildOpen(true)}>
          Open nested modal
        </button>
        {nested && childOpen && (
          <div role="dialog" aria-modal="true" aria-label="Nested modal">
            <div ref={childRef} data-testid="nested-trap">
              <button type="button" data-autofocus onClick={() => setChildOpen(false)}>
                Close nested modal
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function EmptyFocusedModal() {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Pending empty modal">
      <p>Waiting for the operation.</p>
    </div>
  );
}

function ConfirmDialogHarness() {
  const parentRef = useRef<HTMLDivElement>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useFocusTrap(parentRef, true);
  return (
    <div role="dialog" aria-modal="true" aria-label="Parent modal">
      <div ref={parentRef} data-testid="parent-trap">
        <button type="button" data-autofocus onClick={() => setConfirmOpen(true)}>
          Open confirm
        </button>
        <ConfirmDialog
          open={confirmOpen}
          message="Confirm the action"
          onConfirm={() => setConfirmOpen(false)}
          onCancel={() => setConfirmOpen(false)}
        />
      </div>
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

function dispatchDurabilityRecovered() {
  act(() => {
    window.dispatchEvent(new CustomEvent("junban:lifecycle-recovered"));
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
    let resolveRetry!: () => void;
    recoveryMocks.setAppSetting
      .mockRejectedValueOnce(new Error("settings write failed"))
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveRetry = resolve;
          }),
      );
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
    await waitFor(() => expect(retry).toBeDisabled());
    expect(retry).toHaveFocus();
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");

    await act(async () => resolveRetry());
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Save density" })).toHaveFocus());
    expect(document.body).not.toHaveFocus();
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

    const trap = screen.getByTestId("task-detail-trap");
    await waitFor(() => expect(trap).toContainElement(screen.getByRole("alert")));
    expect(screen.getByRole("alert").parentElement).toBe(
      trap.querySelector("[data-recovery-notice-host]"),
    );
    screen.getByRole("button", { name: "Open nested modal" }).focus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Retry save" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Dismiss" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open nested modal" })).toHaveFocus(),
    );
    expect(trap).toContainElement(document.activeElement as HTMLElement);
    expect(document.body).not.toHaveFocus();

    dispatchDurabilityFailure();
    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    await user.click(dismiss);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open nested modal" })).toHaveFocus(),
    );
    expect(trap).toContainElement(document.activeElement as HTMLElement);
    expect(document.body).not.toHaveFocus();
  });

  it("repairs focus inside active Settings when lifecycle recovery removes its focused notice", async () => {
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <FocusedModal label="Settings" />
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const settings = screen.getByRole("dialog", { name: "Settings" });
    const retry = await screen.findByRole("button", { name: "Retry save" });
    await waitFor(() => expect(settings).toContainElement(retry));
    retry.focus();
    expect(retry).toHaveFocus();

    dispatchDurabilityRecovered();

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open nested modal" })).toHaveFocus(),
    );
    expect(settings).toContainElement(document.activeElement as HTMLElement);
    expect(document.body).not.toHaveFocus();
  });

  it("repairs notice removal to the active trap fallback when no child is tabbable", async () => {
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <EmptyFocusedModal />
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const dialog = screen.getByRole("dialog", { name: "Pending empty modal" });
    const retry = await screen.findByRole("button", { name: "Retry save" });
    await waitFor(() => expect(dialog).toContainElement(retry));
    retry.focus();

    dispatchDurabilityRecovered();

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() => expect(dialog).toHaveFocus());
    expect(dialog).toHaveAttribute("tabindex", "-1");
    expect(document.body).not.toHaveFocus();
  });

  it("repairs focus to the global fallback after automatic lifecycle recovery", async () => {
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <main id="main-content" tabIndex={-1}>
            Application
          </main>
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    dismiss.focus();
    expect(dismiss).toHaveFocus();

    dispatchDurabilityRecovered();

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() => expect(document.getElementById("main-content")).toHaveFocus());
    expect(document.body).not.toHaveFocus();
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

    const parent = screen.getByRole("dialog", { name: "Task details" });
    const originalAlert = screen.getByRole("alert");
    await waitFor(() => expect(parent).toContainElement(originalAlert));
    const opener = screen.getByRole("button", { name: "Open nested modal" });
    await user.click(opener);

    screen.getByRole("dialog", { name: "Nested modal" });
    const nestedTrap = screen.getByTestId("nested-trap");
    await waitFor(() => expect(nestedTrap).toContainElement(originalAlert));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Close nested modal" }));

    await waitFor(() => expect(parent).toContainElement(originalAlert));
    expect(opener).toHaveFocus();
  });

  it("moves Retry and Dismiss into an actual nested ConfirmDialog trap", async () => {
    const user = userEvent.setup();
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <ConfirmDialogHarness />
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const parentTrap = screen.getByTestId("parent-trap");
    const alert = screen.getByRole("alert");
    await waitFor(() => expect(parentTrap).toContainElement(alert));
    const opener = screen.getByRole("button", { name: "Open confirm" });
    await user.click(opener);

    const confirm = screen.getByRole("dialog", { name: "Are you sure?" });
    const confirmTrap = confirm.querySelector<HTMLElement>('[data-focus-trap-active="true"]');
    expect(confirmTrap).not.toBeNull();
    await waitFor(() => expect(confirmTrap).toContainElement(alert));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus());

    await user.tab();
    expect(screen.getByRole("button", { name: "Retry save" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Dismiss" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(parentTrap).toContainElement(alert));
    expect(opener).toHaveFocus();
  });

  it("renders the same recovery alert globally when no modal is active", async () => {
    render(
      <RecoveryNoticeProvider>
        <ApplicationLifecycleProvider>
          <main id="main-content" tabIndex={-1}>
            Application
          </main>
        </ApplicationLifecycleProvider>
      </RecoveryNoticeProvider>,
    );
    dispatchDurabilityFailure();

    const alert = await screen.findByRole("alert");
    expect(alert.closest('[role="dialog"]')).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() => expect(document.getElementById("main-content")).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  });
});
