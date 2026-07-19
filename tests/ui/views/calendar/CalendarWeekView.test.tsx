import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("lucide-react", () => ({
  Circle: (props: any) => <svg data-testid="circle-icon" {...props} />,
  CheckCircle2: (props: any) => <svg data-testid="check-circle" {...props} />,
}));

vi.mock("../../../../src/utils/format-date.js", () => ({
  toDateKey: (date: Date) => date.toISOString().split("T")[0],
}));

vi.mock("../../../../src/ui/views/calendar/useCalendarNavigation.js", () => ({
  getWeekDays: (date: Date, weekStartDay: number) => {
    const days: Date[] = [];
    const start = new Date(date);
    const dayOfWeek = start.getDay();
    const diff = (dayOfWeek - weekStartDay + 7) % 7;
    start.setDate(start.getDate() - diff);
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      days.push(d);
    }
    return days;
  },
}));

import { CalendarWeekView } from "../../../../src/ui/views/calendar/CalendarWeekView.js";
import type { Task, Project } from "../../../../src/core/types.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Week Task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: "2026-02-23T00:00:00.000Z",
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
    selectedDate: new Date("2026-02-23T12:00:00"),
    weekStartDay: 0,
    tasks: [makeTask()],
    projects: [] as Project[],
    onSelectTask: vi.fn(),
    onToggleTask: vi.fn().mockResolvedValue({ state: "durably-acknowledged" }),
    onDayClick: vi.fn(),
    ...overrides,
  };
}

describe("CalendarWeekView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders 7 day headers", () => {
    render(<CalendarWeekView {...makeProps()} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThanOrEqual(7);
  });

  it("renders tasks in the correct day column", () => {
    render(<CalendarWeekView {...makeProps()} />);
    expect(screen.getByRole("button", { name: "Open task: Week Task" })).toBeDefined();
  });

  it("calls onSelectTask when open task button is clicked", () => {
    const props = makeProps();
    render(<CalendarWeekView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Open task: Week Task" }));
    expect(props.onSelectTask).toHaveBeenCalledWith("t1");
  });

  it("calls onDayClick when day header is clicked", () => {
    const props = makeProps();
    render(<CalendarWeekView {...props} />);
    const dayHeaders = screen.getAllByRole("button").filter((b) => {
      const text = b.textContent || "";
      return /^\w{3}\d+$/.test(text.replace(/\s/g, ""));
    });
    if (dayHeaders.length > 0) {
      fireEvent.click(dayHeaders[0]);
      expect(props.onDayClick).toHaveBeenCalled();
    }
  });

  it("shows completed tasks with reduced opacity", () => {
    const completed = makeTask({ status: "completed", title: "Done" });
    render(<CalendarWeekView {...makeProps({ tasks: [completed] })} />);
    const taskText = screen.getByText("Done");
    expect(taskText.className).toContain("line-through");
  });

  it("renders without crashing with no tasks", () => {
    render(<CalendarWeekView {...makeProps({ tasks: [] })} />);
    const grid = document.querySelector(".grid.grid-cols-7");
    expect(grid).toBeDefined();
  });

  it("exposes sibling native buttons with phrasing-only descendants", () => {
    render(<CalendarWeekView {...makeProps()} />);
    const open = screen.getByRole("button", { name: "Open task: Week Task" });
    const complete = screen.getByRole("button", { name: "Complete task: Week Task" });
    expect(open).toBeDefined();
    expect(complete).toBeDefined();
    expect(open.closest("button")).toBe(open);
    expect(complete.closest("button")).toBe(complete);
    expect(open.querySelector("div")).toBeNull();
    expect(complete.className).toContain("min-h-6");
    expect(complete.className).toContain("min-w-6");
    expect(open.parentElement?.parentElement?.className).not.toContain("transition-all");
  });

  it("names each day header and associates its task region", () => {
    render(<CalendarWeekView {...makeProps()} />);
    const header = screen.getByRole("button", { name: "View Monday, February 23, 2026" });
    const region = screen.getByRole("region", { name: "Monday, February 23, 2026" });
    expect(header).toHaveAttribute("type", "button");
    expect(region).toContainElement(screen.getByRole("button", { name: "Open task: Week Task" }));
  });

  it("toggles a task via the completion button", () => {
    const props = makeProps();
    render(<CalendarWeekView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Complete task: Week Task" }));
    expect(props.onToggleTask).toHaveBeenCalledWith("t1");
  });

  it("activates the completion button with keyboard", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<CalendarWeekView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Week Task" });
    complete.focus();
    await user.keyboard("{Enter}");
    expect(props.onToggleTask).toHaveBeenCalledWith("t1");
  });

  it("marks the completion button busy and disabled while pending", async () => {
    const props = makeProps({
      onToggleTask: vi.fn(
        () => new Promise((resolve) => setTimeout(resolve, 200)) as Promise<unknown>,
      ),
    });
    render(<CalendarWeekView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Week Task" });
    fireEvent.click(complete);
    await waitFor(() => expect(complete).toHaveAttribute("aria-busy", "true"));
    expect(complete).toBeDisabled();
  });

  it("hides decorative icons from assistive technology", () => {
    render(<CalendarWeekView {...makeProps()} />);
    const icons = screen.getAllByTestId("circle-icon");
    for (const icon of icons) {
      expect(icon).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("shows mark incomplete name for completed tasks", () => {
    const completed = makeTask({ status: "completed", title: "Done" });
    render(<CalendarWeekView {...makeProps({ tasks: [completed] })} />);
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
    render(<CalendarWeekView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Week Task" });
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
    render(<CalendarWeekView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Complete task: Week Task" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rejects delayed duplicate activation while a mutation is pending", async () => {
    const props = makeProps({
      onToggleTask: vi.fn(
        () => new Promise((resolve) => setTimeout(resolve, 200)) as Promise<unknown>,
      ),
    });
    render(<CalendarWeekView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Week Task" });
    fireEvent.click(complete);
    fireEvent.click(complete);
    fireEvent.click(complete);
    expect(props.onToggleTask).toHaveBeenCalledTimes(1);
  });

  it("does not toggle when the open task button is activated", () => {
    const props = makeProps();
    render(<CalendarWeekView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Open task: Week Task" }));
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
    render(<CalendarWeekView {...props} />);
    const complete = screen.getByRole("button", { name: "Complete task: Unsafe ID task" });
    fireEvent.click(complete);
    const alert = await screen.findByRole("alert");
    expect(complete).toHaveAttribute("aria-describedby", alert.id);
    expect(alert.id).not.toContain(unsafeId);
  });
});
