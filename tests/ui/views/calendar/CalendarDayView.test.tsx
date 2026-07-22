import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("lucide-react", () => ({
  Circle: (props: any) => <svg data-testid="circle-icon" {...props} />,
  CheckCircle2: (props: any) => <svg data-testid="check-circle" {...props} />,
  CalendarOff: (props: any) => <svg data-testid="calendar-off" {...props} />,
}));

vi.mock("../../../../src/utils/format-date.js", () => ({
  toDateKey: (date: Date) => date.toISOString().split("T")[0],
  formatTaskTime: (_isoDate: string) => "10:00 AM",
}));

vi.mock("../../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { time_format: "12h" },
  }),
}));

vi.mock("../../../../src/ui/components/EmptyState.js", () => ({
  EmptyState: ({ title }: any) => <div data-testid="empty-state">{title}</div>,
}));

import { CalendarDayView } from "../../../../src/ui/views/calendar/CalendarDayView.js";
import type { Task, Project } from "../../../../src/core/types.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Test Task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: "2026-02-21",
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    selectedDate: new Date("2026-02-21"),
    tasks: [makeTask()],
    projects: [] as Project[],
    onSelectTask: vi.fn(),
    onToggleTask: vi.fn().mockResolvedValue({ state: "durably-acknowledged" }),
    ...overrides,
  };
}

describe("CalendarDayView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders task for the selected day", () => {
    render(<CalendarDayView {...makeProps()} />);
    expect(screen.getByRole("button", { name: "Open task: Test Task" })).toBeDefined();
  });

  it("shows all-day section for tasks without time", () => {
    render(<CalendarDayView {...makeProps()} />);
    expect(screen.getByText("All Day")).toBeDefined();
  });

  it("shows scheduled section for timed tasks", () => {
    const timedTask = makeTask({
      id: "t2",
      title: "Timed Task",
      dueDate: "2026-02-21T10:00:00.000Z",
      dueTime: true,
    });
    const props = makeProps({ tasks: [makeTask(), timedTask] });
    render(<CalendarDayView {...props} />);
    expect(screen.getByText("Scheduled")).toBeDefined();
    expect(screen.getByRole("button", { name: "Open task: Timed Task" })).toBeDefined();
  });

  it("shows empty state when no tasks for the day", () => {
    render(<CalendarDayView {...makeProps({ tasks: [] })} />);
    expect(screen.getByText("No tasks for this day")).toBeDefined();
  });

  it("calls onSelectTask when open task button is clicked", () => {
    const props = makeProps();
    render(<CalendarDayView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Open task: Test Task" }));
    expect(props.onSelectTask).toHaveBeenCalledWith("t1");
  });

  it("shows completed task with strikethrough styling", () => {
    const completed = makeTask({ status: "completed", title: "Done Task" });
    render(<CalendarDayView {...makeProps({ tasks: [completed] })} />);
    const taskText = screen.getByText("Done Task");
    expect(taskText.className).toContain("line-through");
  });

  it("shows project name when task has a project", () => {
    const project: Project = {
      id: "p1",
      name: "Frontend",
      color: "#4073ff",
      icon: null,
      archived: false,
      parentId: null,
      isFavorite: false,
      viewStyle: "list",
      sortOrder: 0,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    };
    const taskWithProject = makeTask({ projectId: "p1" });
    render(<CalendarDayView {...makeProps({ tasks: [taskWithProject], projects: [project] })} />);
    expect(screen.getByText("Frontend")).toBeDefined();
  });

  it("shows priority badge for prioritized tasks", () => {
    const prioritized = makeTask({ priority: 1, title: "Urgent Task" });
    render(<CalendarDayView {...makeProps({ tasks: [prioritized] })} />);
    expect(screen.getByText("P1")).toBeDefined();
  });

  it("exposes sibling native buttons with phrasing-only descendants", () => {
    render(<CalendarDayView {...makeProps()} />);
    const open = screen.getByRole("button", { name: "Open task: Test Task" });
    const complete = screen.getByRole("button", { name: "Complete task: Test Task" });
    expect(open).toBeDefined();
    expect(complete).toBeDefined();
    expect(open.closest("button")).toBe(open);
    expect(complete.closest("button")).toBe(complete);
    expect(open.querySelector("div")).toBeNull();
    expect(complete.className).toContain("min-h-6");
    expect(complete.className).toContain("min-w-6");
    expect(open.parentElement?.parentElement?.className).not.toContain("transition-all");
  });

  it("toggles a task via the completion button", async () => {
    const props = makeProps();
    render(<CalendarDayView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Test Task" });
    fireEvent.click(complete);
    expect(props.onToggleTask).toHaveBeenCalledWith("t1");
    await waitFor(() => expect(complete).not.toHaveAttribute("aria-busy"));
  });

  it("activates the completion button with keyboard", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<CalendarDayView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Test Task" });
    complete.focus();
    await user.keyboard("{Enter}");
    expect(props.onToggleTask).toHaveBeenCalledWith("t1");
  });

  it("marks the completion button busy and disabled while pending", async () => {
    let resolveToggle!: (outcome: { state: "durably-acknowledged" }) => void;
    const props = makeProps({
      onToggleTask: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveToggle = resolve;
          }),
      ),
    });
    render(<CalendarDayView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Test Task" });
    fireEvent.click(complete);
    await waitFor(() => expect(complete).toHaveAttribute("aria-busy", "true"));
    expect(complete).toBeDisabled();

    await act(async () => {
      resolveToggle({ state: "durably-acknowledged" });
    });
    await waitFor(() => expect(complete).not.toHaveAttribute("aria-busy"));
  });

  it("hides decorative icons from assistive technology", () => {
    render(<CalendarDayView {...makeProps()} />);
    const icons = screen.getAllByTestId("circle-icon");
    for (const icon of icons) {
      expect(icon).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("shows mark incomplete name for completed tasks", () => {
    const completed = makeTask({ status: "completed", title: "Done" });
    render(<CalendarDayView {...makeProps({ tasks: [completed] })} />);
    expect(screen.getByRole("button", { name: "Mark task incomplete: Done" })).toBeDefined();
  });

  it("shows task-scoped retryable error feedback after rejection", async () => {
    const props = makeProps({
      onToggleTask: vi.fn().mockResolvedValue({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        message: "Completion rejected",
        retryable: true,
      }),
    });
    render(<CalendarDayView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Test Task" });
    fireEvent.click(complete);
    expect(await screen.findByRole("alert")).toHaveTextContent("Completion rejected");
    await waitFor(() => expect(complete).toHaveFocus());
  });

  it("treats committed-persistence-pending as applied", async () => {
    const props = makeProps({
      onToggleTask: vi.fn().mockResolvedValue({
        state: "committed-persistence-pending",
        operation: "tasks.complete",
        committed: true,
        durablyAcknowledged: false,
        value: {},
        message: "Persisting",
        retryable: false,
      }),
    });
    render(<CalendarDayView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Test Task" });
    fireEvent.click(complete);
    await waitFor(() => expect(complete).not.toHaveAttribute("aria-busy"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rejects delayed duplicate activation while a mutation is pending", async () => {
    let resolveToggle!: (outcome: { state: "durably-acknowledged" }) => void;
    const props = makeProps({
      onToggleTask: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveToggle = resolve;
          }),
      ),
    });
    render(<CalendarDayView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Test Task" });
    fireEvent.click(complete);
    fireEvent.click(complete);
    fireEvent.click(complete);
    expect(props.onToggleTask).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveToggle({ state: "durably-acknowledged" });
    });
    await waitFor(() => expect(complete).not.toHaveAttribute("aria-busy"));
  });

  it("does not toggle when the open task button is activated", () => {
    const props = makeProps();
    render(<CalendarDayView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Open task: Test Task" }));
    expect(props.onSelectTask).toHaveBeenCalledWith("t1");
    expect(props.onToggleTask).not.toHaveBeenCalled();
  });

  it("keeps completion error associated when the task id contains invalid IDREF characters", async () => {
    const unsafeId = "legacy id with spaces";
    const props = makeProps({
      tasks: [makeTask({ id: unsafeId, title: "Unsafe ID task" })],
      onToggleTask: vi.fn().mockResolvedValue({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        message: "Completion rejected",
        retryable: true,
      }),
    });
    render(<CalendarDayView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Unsafe ID task" });
    fireEvent.click(complete);
    const alert = await screen.findByRole("alert");
    expect(complete).toHaveAttribute("aria-describedby", alert.id);
    expect(alert.id).not.toContain(unsafeId);
  });
});
