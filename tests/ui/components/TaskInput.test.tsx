import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";

// Mock lucide-react
vi.mock("lucide-react", () => ({
  Plus: (props: any) => <svg data-testid="plus-icon" {...props} />,
  Flag: (props: any) => <svg data-testid="flag-icon" {...props} />,
  Hash: (props: any) => <svg data-testid="hash-icon" {...props} />,
  Calendar: (props: any) => <svg data-testid="calendar-icon" {...props} />,
  FolderOpen: (props: any) => <svg data-testid="folder-icon" {...props} />,
  Repeat: (props: any) => <svg data-testid="repeat-icon" {...props} />,
  Clock: (props: any) => <svg data-testid="clock-icon" {...props} />,
}));

// Mock task parser — use vi.fn() so we can change behavior per test
const mockParseTask = vi.fn((input: string) => ({
  title: input,
  priority: null,
  tags: [],
  project: null,
  dueDate: null,
  dueTime: false,
  recurrence: null,
}));

vi.mock("../../../src/parser/task-parser.js", () => ({
  parseTask: (...args: any[]) => mockParseTask(...args),
}));

// Mock RecurrencePicker
vi.mock("../../../src/ui/components/RecurrencePicker.js", () => ({
  formatRecurrenceLabel: (r: string) => r,
}));

// Mock SettingsContext
vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: {
      default_priority: "none",
      accent_color: "#3b82f6",
      density: "default",
      font_size: "default",
      reduce_animations: "false",
      week_start: "sunday",
      date_format: "relative",
      time_format: "12h",
      confirm_delete: "true",
      start_view: "inbox",
      sound_enabled: "false",
      sound_volume: "70",
      sound_complete: "true",
      sound_create: "true",
      sound_delete: "true",
      sound_reminder: "true",
    },
    loaded: true,
    updateSetting: vi.fn(),
  }),
}));

import { TaskInput } from "../../../src/ui/components/TaskInput.js";
import { applicationMutationOptionsFromIdempotencyKey } from "../../../src/application/operations.js";
import { parseOperationIdentity } from "../../../src/utils/ids.js";

describe("TaskInput", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParseTask.mockImplementation((input: string) => ({
      title: input,
      priority: null,
      tags: [],
      project: null,
      dueDate: null,
      dueTime: false,
      recurrence: null,
    }));
    cleanup();
  });

  it("calls onSubmit with parsed task on form submit", async () => {
    const onSubmit = vi.fn();
    render(<TaskInput onSubmit={onSubmit} />);

    const input = screen.getByPlaceholderText(/add a task/i);
    fireEvent.change(input, { target: { value: "buy milk" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ title: "buy milk", dueDate: null }),
      "buy milk",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    const key = onSubmit.mock.calls[0][2].idempotencyKey as string;
    expect(parseOperationIdentity(key)).not.toBeNull();
    expect(applicationMutationOptionsFromIdempotencyKey(key)).toEqual({ idempotencyKey: key });
  });

  it("does not submit empty input", () => {
    const onSubmit = vi.fn();
    render(<TaskInput onSubmit={onSubmit} />);

    const input = screen.getByPlaceholderText(/add a task/i);
    fireEvent.submit(input.closest("form")!);

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("applies defaultDueDate when parser returns no date", async () => {
    const onSubmit = vi.fn();
    const defaultDate = new Date("2026-02-17T00:00:00");
    render(<TaskInput onSubmit={onSubmit} defaultDueDate={defaultDate} />);

    const input = screen.getByPlaceholderText(/add a task/i);
    fireEvent.change(input, { target: { value: "buy milk" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const parsed = onSubmit.mock.calls[0][0];
    expect(parsed.dueDate).toEqual(defaultDate);
  });

  it("does not override parser date with defaultDueDate", async () => {
    const parserDate = new Date("2026-03-01T00:00:00");
    // Use mockImplementation (not Once) because parseTask is called for both preview and submit
    mockParseTask.mockImplementation((input: string) => ({
      title: input,
      priority: null,
      tags: [],
      project: null,
      dueDate: parserDate,
      dueTime: false,
      recurrence: null,
    }));

    const onSubmit = vi.fn();
    const defaultDate = new Date("2026-02-17T00:00:00");
    render(<TaskInput onSubmit={onSubmit} defaultDueDate={defaultDate} />);

    const input = screen.getByPlaceholderText(/add a task/i);
    fireEvent.change(input, { target: { value: "buy milk tomorrow" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const parsed = onSubmit.mock.calls[0][0];
    expect(parsed.dueDate).toEqual(parserDate);
  });

  it("does not apply defaultDueDate when none provided", async () => {
    const onSubmit = vi.fn();
    render(<TaskInput onSubmit={onSubmit} />);

    const input = screen.getByPlaceholderText(/add a task/i);
    fireEvent.change(input, { target: { value: "buy milk" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const parsed = onSubmit.mock.calls[0][0];
    expect(parsed.dueDate).toBeNull();
  });

  it("clears input after successful submit", async () => {
    const onSubmit = vi.fn();
    render(<TaskInput onSubmit={onSubmit} />);

    const input = screen.getByPlaceholderText(/add a task/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "buy milk" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });

    await waitFor(() => expect(input.value).toBe(""));
  });

  it("retains a controlled draft and reports the exact submitted value", async () => {
    const onSubmit = vi.fn();
    const onValueChange = vi.fn();
    render(
      <TaskInput onSubmit={onSubmit} value="controlled draft" onValueChange={onValueChange} />,
    );

    const input = screen.getByPlaceholderText(/add a task/i) as HTMLInputElement;
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ title: "controlled draft" }),
      "controlled draft",
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    );
    expect(input).toHaveValue("controlled draft");
  });

  it("retains a rejected create draft, restores focus, and retries with the same identity", async () => {
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce({
        state: "failed",
        operation: "tasks.create",
        committed: undefined,
        message: "Create status is unknown",
        retryable: true,
      })
      .mockResolvedValueOnce({
        state: "durably-acknowledged",
        operation: "tasks.create",
        committed: true,
        durablyAcknowledged: true,
        value: {},
      });
    // Preserve the production callback arity so TaskInput supplies its retained identity.
    const create = (input: any, submittedValue: string, mutation: any) =>
      onSubmit(input, submittedValue, mutation);
    render(<TaskInput onSubmit={create} />);

    const input = screen.getByPlaceholderText(/add a task/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "keep this task" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByRole("alert")).toHaveTextContent("Create status is unknown");
    expect(input).toHaveValue("keep this task");
    await waitFor(() => expect(input).toHaveFocus());
    const firstKey = onSubmit.mock.calls[0][2].idempotencyKey;

    fireEvent.click(screen.getByRole("button", { name: "Retry add" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1][2].idempotencyKey).toBe(firstKey);
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("suppresses duplicate create activation and treats persistence-pending as applied", async () => {
    let resolveCreate!: (value: any) => void;
    const onSubmit = vi.fn(
      (_input: any, _submittedValue: string, _mutation: any) =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );
    render(<TaskInput onSubmit={onSubmit} />);

    const input = screen.getByPlaceholderText(/add a task/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "one create" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));

    await act(async () =>
      resolveCreate({
        state: "committed-persistence-pending",
        operation: "tasks.create",
        committed: true,
        durablyAcknowledged: false,
        message: "Persistence recovery is pending",
        retryable: true,
      }),
    );
    await waitFor(() => expect(input).toHaveValue(""));
    expect(screen.queryByRole("button", { name: "Retry add" })).not.toBeInTheDocument();
  });

  it("renders every parser-preview state with semantic text and boundaries", async () => {
    mockParseTask.mockReturnValue({
      title: "Plan release",
      priority: 2,
      tags: ["accessibility"],
      project: "work",
      dueDate: new Date("2026-03-01T15:00:00.000Z"),
      dueTime: true,
      recurrence: "daily",
      estimatedMinutes: 90,
      deadline: null,
      isSomeday: false,
      dreadLevel: null,
    });
    render(<TaskInput onSubmit={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText(/add a task/i), {
      target: { value: "preview all states" },
    });

    await waitFor(() => expect(screen.getByText("Plan release")).toBeInTheDocument());
    const tokens = screen.getAllByTestId(/task-input-preview-/);
    expect(tokens).toHaveLength(6);
    for (const token of tokens) {
      expect(token).toHaveClass(
        "border-accent-action",
        "bg-surface-tertiary",
        "text-on-surface-secondary",
      );
    }
    for (const icon of [
      "flag-icon",
      "calendar-icon",
      "hash-icon",
      "folder-icon",
      "repeat-icon",
      "clock-icon",
    ]) {
      expect(screen.getByTestId(icon)).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("renders custom placeholder", () => {
    render(<TaskInput onSubmit={() => {}} placeholder="Custom placeholder" />);
    expect(screen.getByPlaceholderText("Custom placeholder")).toBeTruthy();
  });
});
