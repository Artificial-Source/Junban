import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState, type ComponentProps } from "react";
import type { TimezoneOffsetResolver } from "../../../src/ui/utils/local-wall-time.js";

vi.mock("lucide-react", () => ({
  ChevronLeft: (props: any) => <svg data-testid="chevron-left" {...props} />,
  ChevronRight: (props: any) => <svg data-testid="chevron-right" {...props} />,
}));

import { DatePicker } from "../../../src/ui/components/DatePicker.js";

const fixedOffset =
  (minutes: number): TimezoneOffsetResolver =>
  () =>
    minutes;
const newYork2024: TimezoneOffsetResolver = (instantMs) => {
  if (instantMs < Date.parse("2024-03-10T07:00:00.000Z")) return 300;
  if (instantMs < Date.parse("2024-11-03T06:00:00.000Z")) return 240;
  return 300;
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function dateButton(dateValue: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(`[data-date="${dateValue}"]`);
  if (!button) throw new Error(`Missing calendar day ${dateValue}`);
  return button;
}

function TriggeredPickerHarness() {
  const [open, setOpen] = useState(false);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <div role="dialog" aria-modal="true" aria-label="Task details">
      <button
        ref={triggerRef}
        type="button"
        onClick={(event) => {
          setPortalTarget(event.currentTarget.closest<HTMLElement>('[role="dialog"]'));
          setOpen(true);
        }}
      >
        Set reminder
      </button>
      {open && (
        <DatePicker
          value="2026-03-15T14:00:00.000Z"
          onChange={() => undefined}
          onClose={() => setOpen(false)}
          showTime
          triggerRef={triggerRef}
          portalTarget={portalTarget}
          offsetResolver={fixedOffset(300)}
          timezoneLabel="Test/Eastern"
        />
      )}
    </div>
  );
}

function ContextPickerHarness({ returnFocusTarget }: { returnFocusTarget: HTMLElement }) {
  const [open, setOpen] = useState(true);
  return open ? (
    <DatePicker
      value="2026-03-15T14:00:00.000Z"
      onChange={() => undefined}
      onClose={() => setOpen(false)}
      showTime
      fixedPosition={{ x: 10, y: 10 }}
      returnFocusTarget={returnFocusTarget}
      offsetResolver={fixedOffset(300)}
      timezoneLabel="Test/Eastern"
    />
  ) : null;
}

describe("DatePicker date-only behavior", () => {
  const onChange = vi.fn();
  const onClose = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-03-10T12:00:00.000Z");
    vi.clearAllMocks();
    Object.defineProperty(window, "innerWidth", { value: 1024, writable: true });
    Object.defineProperty(window, "innerHeight", { value: 768, writable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders labeled calendar controls and day names", () => {
    render(<DatePicker value={null} onChange={onChange} onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "Choose date" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Date" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous month" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next month" })).toBeInTheDocument();
    expect(dateButton("2026-03-15")).toHaveAccessibleName(/Sunday, March 15, 2026/i);
    for (const heading of ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]) {
      expect(screen.getByText(heading)).toBeInTheDocument();
    }
  });

  it("preserves immediate date-only selection behavior", () => {
    render(<DatePicker value={null} onChange={onChange} onClose={onClose} />);

    fireEvent.click(dateButton("2026-03-15"));
    expect(onChange).toHaveBeenCalledWith("2026-03-15T00:00:00", {
      localWallTime: { year: 2026, month: 3, day: 15, hour: 0, minute: 0 },
      hasTime: false,
    });
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("preserves immediate date-only quick options", () => {
    render(<DatePicker value={null} onChange={onChange} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-03-10T00:00:00", {
      localWallTime: { year: 2026, month: 3, day: 10, hour: 0, minute: 0 },
      hasTime: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "No date" }));
    expect(onChange).toHaveBeenLastCalledWith(null, {
      localWallTime: null,
      hasTime: false,
    });
  });

  it("navigates months and highlights the selected date", () => {
    render(<DatePicker value="2026-03-15T00:00:00" onChange={onChange} onClose={onClose} />);

    expect(screen.getByText(/March.*2026|2026.*March/i)).toBeInTheDocument();
    expect(dateButton("2026-03-15")).toHaveClass("bg-accent-action");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText(/February.*2026|2026.*February/i)).toBeInTheDocument();
  });

  it("renders as a clamped portal when fixedPosition is provided", () => {
    Object.defineProperty(window, "innerWidth", { value: 400, writable: true });
    Object.defineProperty(window, "innerHeight", { value: 300, writable: true });

    render(
      <DatePicker
        value={null}
        onChange={onChange}
        onClose={onClose}
        fixedPosition={{ x: 500, y: 500 }}
      />,
    );

    const picker = screen.getByTestId("date-picker");
    expect(picker).toHaveClass("fixed");
    expect(Number.parseInt(picker.style.left)).toBeLessThan(500);
    expect(Number.parseInt(picker.style.top)).toBeLessThan(500);
  });
});

describe("DatePicker date/time draft", () => {
  const onChange = vi.fn();
  const onClose = vi.fn();
  const easternStandardTime = fixedOffset(300);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-03-10T12:00:00.000Z");
    vi.clearAllMocks();
    Object.defineProperty(window, "innerWidth", { value: 1024, writable: true });
    Object.defineProperty(window, "innerHeight", { value: 768, writable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderDateTimePicker(overrides: Partial<ComponentProps<typeof DatePicker>> = {}) {
    return render(
      <DatePicker
        value="2026-03-15T14:00:00.000Z"
        onChange={onChange}
        onClose={onClose}
        showTime
        offsetResolver={easternStandardTime}
        timezoneLabel="Test/Eastern"
        {...overrides}
      />,
    );
  }

  it("edits an existing UTC instant as its current local date and time", () => {
    renderDateTimePicker();

    expect(dateButton("2026-03-15")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Time")).toHaveValue("09:00");
    expect(screen.getByText("Time zone: Test/Eastern (UTC−05:00)")).toBeInTheDocument();
  });

  it("does not commit a date or time until Apply, then emits one canonical UTC ISO instant", () => {
    renderDateTimePicker();

    fireEvent.click(dateButton("2026-03-16"));
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "10:30" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("2026-03-16T15:30:00.000Z", {
      localWallTime: { year: 2026, month: 3, day: 16, hour: 10, minute: 30 },
      hasTime: true,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("guards Escape, outside click, and Cancel while a save is unresolved", async () => {
    const save = deferred<{
      state: "failed";
      operation: "tasks.update";
      committed: false;
      message: string;
      retryable: true;
    }>();
    renderDateTimePicker({ onChange: () => save.promise });
    fireEvent.click(dateButton("2026-03-16"));
    const apply = screen.getByRole("button", { name: "Apply" });
    fireEvent.click(apply);

    expect(apply).toBeDisabled();
    expect(screen.getByTestId("date-picker")).toHaveAttribute("aria-busy", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Save in progress");
    expect(dateButton("2026-03-16")).toHaveAttribute("aria-pressed", "true");

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.update",
        committed: false,
        message: "Date save rejected",
        retryable: true,
      }),
    );
    act(() => vi.runOnlyPendingTimers());

    expect(screen.getByRole("alert")).toHaveTextContent("Date save rejected");
    expect(onClose).not.toHaveBeenCalled();
    expect(apply).toHaveFocus();
  });

  it("keeps the date/time draft open and focused when an update is rejected", async () => {
    const rejectedUpdate = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.update",
      committed: false,
      message: "Reminder rejected",
      retryable: true,
    });
    renderDateTimePicker({ onChange: rejectedUpdate });
    const apply = screen.getByRole("button", { name: "Apply" });

    await act(async () => {
      fireEvent.click(apply);
      await Promise.resolve();
    });
    act(() => vi.runOnlyPendingTimers());

    expect(screen.getByRole("alert")).toHaveTextContent("Reminder rejected");
    expect(screen.getByTestId("date-picker")).toBeInTheDocument();
    expect(apply).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps quick-option selection in the draft until Apply", () => {
    renderDateTimePicker();

    fireEvent.click(screen.getByRole("button", { name: "Tomorrow" }));
    expect(dateButton("2026-03-11")).toHaveAttribute("aria-pressed", "true");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenCalledWith("2026-03-11T14:00:00.000Z", {
      localWallTime: { year: 2026, month: 3, day: 11, hour: 9, minute: 0 },
      hasTime: true,
    });
  });

  it("commits clearing only when No date is applied", () => {
    renderDateTimePicker();

    fireEvent.click(screen.getByRole("button", { name: "No date" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenCalledWith(null, {
      localWallTime: null,
      hasTime: false,
    });
  });

  it("Cancel, Escape, and outside click close without mutation", () => {
    const cancel = renderDateTimePicker();
    fireEvent.click(dateButton("2026-03-16"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    cancel.unmount();

    vi.clearAllMocks();
    const escape = renderDateTimePicker();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    escape.unmount();

    vi.clearAllMocks();
    renderDateTimePicker();
    fireEvent.mouseDown(document.body);
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("marks local midnight as untimed across a non-UTC DST boundary", () => {
    renderDateTimePicker({
      value: "2024-03-10T05:00:00.000Z",
      offsetResolver: newYork2024,
      timezoneLabel: "America/New_York",
    });

    expect(screen.getByLabelText("Time")).toHaveValue("00:00");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onChange).toHaveBeenCalledWith("2024-03-10T05:00:00.000Z", {
      localWallTime: { year: 2024, month: 3, day: 10, hour: 0, minute: 0 },
      hasTime: false,
    });
  });

  it("marks a selected post-transition local time as timed", () => {
    renderDateTimePicker({
      value: "2024-03-10T05:00:00.000Z",
      offsetResolver: newYork2024,
      timezoneLabel: "America/New_York",
    });

    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "03:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onChange).toHaveBeenCalledWith("2024-03-10T07:30:00.000Z", {
      localWallTime: { year: 2024, month: 3, day: 10, hour: 3, minute: 30 },
      hasTime: true,
    });
  });

  it("blocks Apply with an accessible error for a spring-forward gap", () => {
    renderDateTimePicker({
      value: "2024-03-10T06:30:00.000Z",
      offsetResolver: newYork2024,
      timezoneLabel: "America/New_York",
    });

    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "02:30" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/does not exist.*clocks move forward/i);
    expect(screen.getByLabelText("Time")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("offers deterministic accessible earlier/later choices for a repeated time", () => {
    renderDateTimePicker({
      value: "2024-11-03T05:30:00.000Z",
      offsetResolver: newYork2024,
      timezoneLabel: "America/New_York",
    });

    expect(screen.getByText(/This time occurs twice/i)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Earlier (UTC−04:00)" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Later (UTC−05:00)" })).not.toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: "Later (UTC−05:00)" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenCalledWith("2024-11-03T06:30:00.000Z", {
      localWallTime: { year: 2024, month: 11, day: 3, hour: 1, minute: 30 },
      hasTime: true,
    });
  });

  it("preserves the later occurrence when editing an existing repeated instant", () => {
    renderDateTimePicker({
      value: "2024-11-03T06:30:00.000Z",
      offsetResolver: newYork2024,
      timezoneLabel: "America/New_York",
    });

    expect(screen.getByRole("radio", { name: "Later (UTC−05:00)" })).toBeChecked();
  });

  it("traps focus within the modal date/time picker", () => {
    renderDateTimePicker();

    const firstControl = screen.getByRole("button", { name: "Today" });
    const lastControl = screen.getByRole("button", { name: "Apply" });
    lastControl.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(firstControl).toHaveFocus();

    firstControl.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(lastControl).toHaveFocus();
  });

  it("focuses the selected day on open and restores the trigger on unmount", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open reminder";
    document.body.append(trigger);
    trigger.focus();
    const triggerRef = { current: trigger };

    const view = renderDateTimePicker({ triggerRef });
    expect(dateButton("2026-03-15")).toHaveFocus();
    view.unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it.each(["Cancel", "Apply", "Escape"] as const)(
    "restores trigger focus after %s closes the picker",
    (closeWith) => {
      render(<TriggeredPickerHarness />);
      const trigger = screen.getByRole("button", { name: "Set reminder" });
      trigger.focus();
      fireEvent.click(trigger);

      if (closeWith === "Escape") {
        fireEvent.keyDown(document, { key: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: closeWith }));
      }

      expect(screen.queryByTestId("date-picker")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    },
  );

  it("portals a task-detail picker inside its owning modal dialog", () => {
    render(<TriggeredPickerHarness />);
    const trigger = screen.getByRole("button", { name: "Set reminder" });
    fireEvent.click(trigger);

    const taskDetails = screen.getByRole("dialog", { name: "Task details" });
    const picker = screen.getByRole("dialog", { name: "Choose date and time" });
    expect(taskDetails).toContainElement(picker);
    expect(picker).toHaveAttribute("aria-modal", "true");
  });

  it("restores an explicit task-row target for a standalone context picker", () => {
    const taskRow = document.createElement("div");
    taskRow.tabIndex = 0;
    taskRow.setAttribute("role", "button");
    taskRow.setAttribute("aria-label", "Task: Context task");
    const disappearingMenuItem = document.createElement("button");
    document.body.append(taskRow, disappearingMenuItem);
    disappearingMenuItem.focus();

    render(<ContextPickerHarness returnFocusTarget={taskRow} />);
    disappearingMenuItem.remove();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(taskRow).toHaveFocus();
    taskRow.remove();
  });

  it("uses a scrollable clamped surface with visible sticky actions at 320px", () => {
    Object.defineProperty(window, "innerWidth", { value: 320, writable: true });
    Object.defineProperty(window, "innerHeight", { value: 240, writable: true });

    renderDateTimePicker({ fixedPosition: { x: 500, y: 500 } });
    const picker = screen.getByTestId("date-picker");
    expect(picker).toHaveClass("max-w-[calc(100vw-1rem)]");
    expect(picker).toHaveClass("max-h-[calc(100dvh-0.5rem)]");
    expect(picker).toHaveClass("overflow-hidden", "flex", "flex-col");
    expect(picker.querySelector(".overflow-y-auto")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" }).parentElement).toHaveClass(
      "flex-shrink-0",
    );
    expect(Number.parseInt(picker.style.left)).toBeGreaterThanOrEqual(8);
    expect(Number.parseInt(picker.style.top)).toBeGreaterThanOrEqual(4);
  });

  it("exposes dialog, date, time, timezone, and navigation semantics", () => {
    renderDateTimePicker();

    expect(screen.getByRole("dialog", { name: "Choose date and time" })).toHaveAttribute(
      "aria-modal",
      "true",
    );
    expect(screen.getByRole("group", { name: "Date" })).toBeInTheDocument();
    expect(screen.getByLabelText("Time")).toBeInTheDocument();
    expect(screen.getByText(/Time zone: Test\/Eastern/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous month" })).toHaveClass("min-h-10");
    expect(dateButton("2026-03-15")).toHaveClass("h-9", "w-9");
  });
});
