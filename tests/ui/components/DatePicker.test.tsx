import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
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

function dateButton(dateValue: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(`[data-date="${dateValue}"]`);
  if (!button) throw new Error(`Missing calendar day ${dateValue}`);
  return button;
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
    expect(onChange).toHaveBeenCalledWith("2026-03-15T00:00:00");
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("preserves immediate date-only quick options", () => {
    render(<DatePicker value={null} onChange={onChange} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-03-10T00:00:00");
    fireEvent.click(screen.getByRole("button", { name: "No date" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("navigates months and highlights the selected date", () => {
    render(<DatePicker value="2026-03-15T00:00:00" onChange={onChange} onClose={onClose} />);

    expect(screen.getByText(/March.*2026|2026.*March/i)).toBeInTheDocument();
    expect(dateButton("2026-03-15")).toHaveClass("bg-accent");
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
    expect(onChange).toHaveBeenCalledWith("2026-03-16T15:30:00.000Z");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps quick-option selection in the draft until Apply", () => {
    renderDateTimePicker();

    fireEvent.click(screen.getByRole("button", { name: "Tomorrow" }));
    expect(dateButton("2026-03-11")).toHaveAttribute("aria-pressed", "true");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenCalledWith("2026-03-11T14:00:00.000Z");
  });

  it("commits clearing only when No date is applied", () => {
    renderDateTimePicker();

    fireEvent.click(screen.getByRole("button", { name: "No date" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenCalledWith(null);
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
    expect(onChange).toHaveBeenCalledWith("2024-11-03T06:30:00.000Z");
  });

  it("preserves the later occurrence when editing an existing repeated instant", () => {
    renderDateTimePicker({
      value: "2024-11-03T06:30:00.000Z",
      offsetResolver: newYork2024,
      timezoneLabel: "America/New_York",
    });

    expect(screen.getByRole("radio", { name: "Later (UTC−05:00)" })).toBeChecked();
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
      "false",
    );
    expect(screen.getByRole("group", { name: "Date" })).toBeInTheDocument();
    expect(screen.getByLabelText("Time")).toBeInTheDocument();
    expect(screen.getByText(/Time zone: Test\/Eastern/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous month" })).toHaveClass("min-h-10");
    expect(dateButton("2026-03-15")).toHaveClass("h-9", "w-9");
  });
});
