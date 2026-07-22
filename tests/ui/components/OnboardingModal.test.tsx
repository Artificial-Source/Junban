import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("lucide-react", () => ({
  CheckCircle2: (props: any) => <svg data-testid="icon-check" {...props} />,
  Sparkles: (props: any) => <svg data-testid="icon-sparkles" {...props} />,
  Sun: (props: any) => <svg data-testid="icon-sun" {...props} />,
  Moon: (props: any) => <svg data-testid="icon-moon" {...props} />,
  Snowflake: (props: any) => <svg data-testid="icon-snowflake" {...props} />,
  Minus: (props: any) => <svg data-testid="icon-minus" {...props} />,
  Layers: (props: any) => <svg data-testid="icon-layers" {...props} />,
  Rocket: (props: any) => <svg data-testid="icon-rocket" {...props} />,
  Bot: (props: any) => <svg data-testid="icon-bot" {...props} />,
  Type: (props: any) => <svg data-testid="icon-type" {...props} />,
  Command: (props: any) => <svg data-testid="icon-command" {...props} />,
  Puzzle: (props: any) => <svg data-testid="icon-puzzle" {...props} />,
  Check: (props: any) => <svg data-testid="icon-check-small" {...props} />,
}));

const onboardingMocks = vi.hoisted(() => ({
  hydrationStatus: "ready" as "ready" | "error",
  updateSetting: vi.fn(),
  approvePluginPermissions: vi.fn(),
  setAppSetting: vi.fn(),
  diagnostic: vi.fn(),
}));

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { accent_color: "#3b82f6" },
    loaded: true,
    hydrationStatus: onboardingMocks.hydrationStatus,
    updateSetting: (...args: any[]) => onboardingMocks.updateSetting(...args),
  }),
}));

vi.mock("../../../src/ui/api/plugins.js", () => ({
  approvePluginPermissions: (...args: any[]) => onboardingMocks.approvePluginPermissions(...args),
}));

vi.mock("../../../src/ui/api/settings.js", () => ({
  setAppSetting: (...args: any[]) => onboardingMocks.setAppSetting(...args),
}));

vi.mock("../../../src/utils/diagnostics.js", () => ({
  recordDiagnostic: (...args: any[]) => onboardingMocks.diagnostic(...args),
}));

vi.mock("../../../src/ui/themes/manager.js", () => ({
  themeManager: {
    setTheme: vi.fn(),
  },
}));

import { OnboardingModal } from "../../../src/ui/components/OnboardingModal.js";

function settingSuccess(key: string, value: unknown) {
  return Promise.resolve({ ok: true, key, value });
}

function goToReadyStep() {
  fireEvent.click(screen.getByText("Get Started"));
  fireEvent.click(screen.getByText("Next"));
  fireEvent.click(screen.getByText("Next"));
  fireEvent.click(screen.getByText("Set up later"));
}

describe("OnboardingModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    onboardingMocks.hydrationStatus = "ready";
    onboardingMocks.updateSetting.mockImplementation(settingSuccess);
    onboardingMocks.approvePluginPermissions.mockResolvedValue(undefined);
    onboardingMocks.setAppSetting.mockResolvedValue(undefined);
  });

  it("renders nothing when closed", () => {
    const { container } = render(<OnboardingModal open={false} onComplete={vi.fn()} />);
    expect(container.firstElementChild).toBeNull();
  });

  it("renders welcome step when open", () => {
    render(<OnboardingModal open={true} onComplete={vi.fn()} />);
    expect(screen.getByText("Welcome to Junban")).toBeDefined();
  });

  it("owns a named modal focus scope, isolates the background, and restores its opener", () => {
    const onComplete = vi.fn();
    const view = render(
      <>
        <button type="button">Open onboarding</button>
        <OnboardingModal open={false} onComplete={onComplete} />
      </>,
    );
    const opener = screen.getByRole("button", { name: "Open onboarding" });
    opener.focus();

    view.rerender(
      <>
        <button type="button">Open onboarding</button>
        <OnboardingModal open={true} onComplete={onComplete} />
      </>,
    );

    const dialog = screen.getByRole("dialog", { name: "Set up Junban" });
    const getStarted = screen.getByRole("button", { name: "Get Started" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(opener).toHaveAttribute("aria-hidden", "true");
    expect(opener).toHaveProperty("inert", true);
    expect(getStarted).toHaveFocus();

    fireEvent.keyDown(document, { key: "Tab" });
    expect(getStarted).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(getStarted).toHaveFocus();

    view.rerender(
      <>
        <button type="button">Open onboarding</button>
        <OnboardingModal open={false} onComplete={onComplete} />
      </>,
    );

    expect(opener).not.toHaveAttribute("aria-hidden");
    expect(opener).toHaveProperty("inert", false);
    expect(opener).toHaveFocus();
  });

  it("exposes a keyboard-reachable Server Connection settings action on Welcome after hydration fails", async () => {
    onboardingMocks.hydrationStatus = "error";
    const onRequestOpenServerConnectionSettings = vi.fn();
    const user = userEvent.setup();
    render(
      <OnboardingModal
        open={true}
        onComplete={vi.fn()}
        onRequestOpenServerConnectionSettings={onRequestOpenServerConnectionSettings}
      />,
    );

    const action = screen.getByRole("button", { name: "Open Server Connection settings" });
    expect(action.closest('[role="dialog"]')).toBe(screen.getByRole("dialog"));
    await user.tab();
    expect(action).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(onRequestOpenServerConnectionSettings).toHaveBeenCalledTimes(1);
    expect(onboardingMocks.setAppSetting).not.toHaveBeenCalled();
  });

  it("does not show Server Connection recovery during normal hydration", () => {
    render(
      <OnboardingModal
        open={true}
        onComplete={vi.fn()}
        onRequestOpenServerConnectionSettings={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Open Server Connection settings" })).toBeNull();
  });

  it("navigates to theme step on Get Started click", () => {
    render(<OnboardingModal open={true} onComplete={vi.fn()} />);
    fireEvent.click(screen.getByText("Get Started"));
    expect(screen.getByText("Pick your look")).toBeDefined();
  });

  it("navigates to preset step from theme step", () => {
    render(<OnboardingModal open={true} onComplete={vi.fn()} />);
    fireEvent.click(screen.getByText("Get Started"));
    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText("How much do you want to see?")).toBeDefined();
  });

  it("navigates back from theme step to welcome", () => {
    render(<OnboardingModal open={true} onComplete={vi.fn()} />);
    fireEvent.click(screen.getByText("Get Started"));
    fireEvent.click(screen.getByText("Back"));
    expect(screen.getByText("Welcome to Junban")).toBeDefined();
  });

  it("shows preset options on step 2", () => {
    render(<OnboardingModal open={true} onComplete={vi.fn()} />);
    fireEvent.click(screen.getByText("Get Started"));
    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText("Minimal")).toBeDefined();
    expect(screen.getByText("Standard")).toBeDefined();
    expect(screen.getByText("Everything")).toBeDefined();
    expect(
      screen.getByText("Start simple. You can always add more later in Settings."),
    ).toBeDefined();
    expect(screen.getByText("Recommended to start: just Inbox, Today, and Upcoming")).toBeDefined();
  });

  it("navigates through AI step to ready step", () => {
    render(<OnboardingModal open={true} onComplete={vi.fn()} />);
    fireEvent.click(screen.getByText("Get Started"));
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText("AI Assistant")).toBeDefined();
    fireEvent.click(screen.getByText("Set up later"));
    expect(screen.getByText("You're all set!")).toBeDefined();
  });

  it("awaits setting writes and the completion marker before calling onComplete", async () => {
    let completeMarker!: () => void;
    onboardingMocks.setAppSetting.mockImplementationOnce(
      () => new Promise<void>((resolve) => (completeMarker = resolve)),
    );
    const onComplete = vi.fn();
    render(<OnboardingModal open={true} onComplete={onComplete} />);
    goToReadyStep();
    fireEvent.click(screen.getByText("Start using Junban"));

    await waitFor(() =>
      expect(onboardingMocks.setAppSetting).toHaveBeenCalledWith("onboarding_completed", "true"),
    );
    expect(onComplete).not.toHaveBeenCalled();

    completeMarker();
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
  });

  it("keeps selections open and does not mark completion after a partial setting failure", async () => {
    onboardingMocks.updateSetting.mockImplementation((key: string, value: unknown) =>
      Promise.resolve(
        key === "nudge_enabled"
          ? { ok: false, key, value, error: "offline" }
          : { ok: true, key, value },
      ),
    );
    const onComplete = vi.fn();
    render(<OnboardingModal open={true} onComplete={onComplete} />);
    fireEvent.click(screen.getByText("Get Started"));
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(screen.getByText("Standard"));
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(screen.getByText("Set up later"));
    fireEvent.click(screen.getByText("Start using Junban"));

    expect(await screen.findByRole("alert")).toHaveTextContent("retry setup");
    expect(screen.getByText("You're all set!")).toBeInTheDocument();
    expect(onboardingMocks.approvePluginPermissions).toHaveBeenCalledTimes(4);
    expect(onboardingMocks.setAppSetting).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("awaits every plugin approval and offers retry when one approval fails", async () => {
    onboardingMocks.approvePluginPermissions.mockRejectedValueOnce(new Error("approval failed"));
    const onComplete = vi.fn();
    render(<OnboardingModal open={true} onComplete={onComplete} />);
    fireEvent.click(screen.getByText("Get Started"));
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(screen.getByText("Standard"));
    fireEvent.click(screen.getByText("Next"));
    fireEvent.click(screen.getByText("Set up later"));
    fireEvent.click(screen.getByText("Start using Junban"));

    await screen.findByRole("button", { name: "Retry setup" });
    expect(onboardingMocks.approvePluginPermissions).toHaveBeenCalledTimes(4);
    expect(onboardingMocks.setAppSetting).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("does not complete after an in-flight attempt is unmounted", async () => {
    const pendingWrites: Array<() => void> = [];
    onboardingMocks.updateSetting.mockImplementation(
      (key: string, value: unknown) =>
        new Promise((resolve) => pendingWrites.push(() => resolve({ ok: true, key, value }))),
    );
    const onComplete = vi.fn();
    const { unmount } = render(<OnboardingModal open={true} onComplete={onComplete} />);
    goToReadyStep();
    fireEvent.click(screen.getByText("Start using Junban"));
    expect(pendingWrites).toHaveLength(5);

    unmount();
    await act(async () => pendingWrites.forEach((resolve) => resolve()));

    expect(onboardingMocks.setAppSetting).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("retries the completion marker without closing the modal", async () => {
    onboardingMocks.setAppSetting
      .mockRejectedValueOnce(new Error("marker failed"))
      .mockResolvedValueOnce(undefined);
    const onComplete = vi.fn();
    render(<OnboardingModal open={true} onComplete={onComplete} />);
    goToReadyStep();
    fireEvent.click(screen.getByText("Start using Junban"));

    fireEvent.click(await screen.findByRole("button", { name: "Retry setup" }));
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(onboardingMocks.setAppSetting).toHaveBeenCalledTimes(2);
  });

  it("offers a keyboard-reachable Server Connection settings recovery action after protected setup writes fail", async () => {
    onboardingMocks.updateSetting.mockResolvedValue({
      ok: false,
      key: "accent_color",
      value: "#3b82f6",
      error: "401 Unauthorized",
    });
    const onRequestOpenServerConnectionSettings = vi.fn();
    render(
      <OnboardingModal
        open={true}
        onComplete={vi.fn()}
        onRequestOpenServerConnectionSettings={onRequestOpenServerConnectionSettings}
      />,
    );
    goToReadyStep();
    fireEvent.click(screen.getByText("Start using Junban"));

    const action = await screen.findByRole("button", {
      name: "Open Server Connection settings",
    });
    action.focus();
    expect(action).toHaveFocus();
    fireEvent.click(action);

    expect(onRequestOpenServerConnectionSettings).toHaveBeenCalledTimes(1);
    expect(onboardingMocks.setAppSetting).not.toHaveBeenCalled();
  });
});
