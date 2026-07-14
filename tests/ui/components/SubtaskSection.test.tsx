import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("lucide-react", () => ({
  Plus: (props: any) => <svg data-testid="plus-icon" {...props} />,
  ChevronDown: (props: any) => <svg data-testid="chevron-down" {...props} />,
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: any) => (
    <div data-instructions={props.accessibility?.screenReaderInstructions?.draggable}>
      <button
        data-testid="simulate-reorder"
        onClick={() => props.onDragEnd?.({ active: { id: "c1" }, over: { id: "c2" } })}
      />
      {props.children}
    </div>
  ),
  closestCenter: vi.fn(),
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: () => ({}),
  useSensors: () => [],
}));

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: (props: any) => <div>{props.children}</div>,
  sortableKeyboardCoordinates: vi.fn(),
  verticalListSortingStrategy: {},
}));

vi.mock("../../../src/ui/components/SubtaskBlock.js", () => ({
  SortableSubtaskBlock: (props: any) => (
    <div data-testid={`subtask-${props.task.id}`}>
      {props.isEditing ? (
        <span data-testid="editing">{props.editTitle}</span>
      ) : (
        <span>{props.task.title}</span>
      )}
      {props.onToggle && (
        <button
          data-testid={`toggle-${props.task.id}`}
          onClick={() => props.onToggle(props.task.id)}
        />
      )}
    </div>
  ),
}));

import { SubtaskSection } from "../../../src/ui/components/SubtaskSection.js";
import type { Task } from "../../../src/core/types.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "parent",
    title: "Parent Task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-02-20T10:00:00.000Z",
    updatedAt: "2026-02-20T10:00:00.000Z",
    ...overrides,
  };
}

describe("SubtaskSection", () => {
  const parentTask = makeTask({ id: "parent" });
  const child1 = makeTask({ id: "c1", title: "Child 1", parentId: "parent", status: "completed" });
  const child2 = makeTask({ id: "c2", title: "Child 2", parentId: "parent", status: "pending" });

  const defaultProps = {
    task: parentTask,
    allTasks: [parentTask, child1, child2],
    editingSubtaskId: null,
    editingSubtaskTitle: "",
    focusedSubtaskIdx: -1,
    onEditTitleChange: vi.fn(),
    onStartEdit: vi.fn(),
    onSaveEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onFocusedIdxChange: vi.fn(),
    onAddSubtask: vi.fn(),
  };

  it("renders subtask list with children", () => {
    render(<SubtaskSection {...defaultProps} />);
    expect(screen.getByText("Child 1")).toBeTruthy();
    expect(screen.getByText("Child 2")).toBeTruthy();
  });

  it("provides keyboard drag instructions for named child activators", () => {
    const { container } = render(<SubtaskSection {...defaultProps} />);
    expect(
      container.querySelector("[data-instructions]")?.getAttribute("data-instructions"),
    ).toMatch(/press Space.*arrow keys/i);
  });

  it("shows completion progress count", () => {
    render(<SubtaskSection {...defaultProps} />);
    // 1 completed out of 2
    expect(screen.getByText("1/2")).toBeTruthy();
  });

  it("shows Sub-tasks header", () => {
    render(<SubtaskSection {...defaultProps} />);
    expect(screen.getByText("Sub-tasks")).toBeTruthy();
  });

  it("shows add sub-task button when onAddSubtask is provided", () => {
    render(<SubtaskSection {...defaultProps} />);
    expect(screen.getByText("Add sub-task")).toBeTruthy();
  });

  it("opens the explicitly named detail add editor from the keyboard", async () => {
    const user = userEvent.setup();
    render(<SubtaskSection {...defaultProps} />);

    const addButton = screen.getByRole("button", {
      name: "Add sub-task in task details for Parent Task",
    });
    addButton.focus();
    await user.keyboard("{Enter}");

    const input = screen.getByRole("textbox", {
      name: "New sub-task title in task details for Parent Task",
    });
    expect(input).toHaveAccessibleName("New sub-task title in task details for Parent Task");
    expect(input).toHaveFocus();
  });

  it("retains an add draft, expanded controls, and focus when creation is rejected", async () => {
    const onAddSubtask = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.create",
      committed: false,
      message: "Sub-task rejected",
      retryable: true,
    });
    const { rerender } = render(<SubtaskSection {...defaultProps} onAddSubtask={onAddSubtask} />);
    fireEvent.click(screen.getByTitle("Add sub-task"));
    const input = screen.getByPlaceholderText("Add a sub-task...");
    fireEvent.change(input, { target: { value: "Keep this draft" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByRole("alert")).toHaveTextContent("Sub-task rejected");
    expect(input).toHaveValue("Keep this draft");
    expect(screen.getByText("Child 1")).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveFocus());

    const refreshedParent = makeTask({ id: "parent", priority: 1 });
    rerender(
      <SubtaskSection
        {...defaultProps}
        task={refreshedParent}
        allTasks={[refreshedParent, child1, child2]}
        onAddSubtask={onAddSubtask}
      />,
    );
    expect(screen.getByPlaceholderText("Add a sub-task...")).toHaveValue("Keep this draft");
    expect(screen.getByRole("alert")).toHaveTextContent("Sub-task rejected");

    const nextParent = makeTask({ id: "next-parent" });
    rerender(
      <SubtaskSection
        {...defaultProps}
        task={nextParent}
        allTasks={[nextParent]}
        onAddSubtask={onAddSubtask}
      />,
    );
    expect(screen.queryByPlaceholderText("Add a sub-task...")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("restores authoritative child order and reports a rejected reorder", async () => {
    const onReorder = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.reorder",
      committed: false,
      message: "Order rejected",
      retryable: true,
    });
    render(<SubtaskSection {...defaultProps} onReorder={onReorder} />);

    fireEvent.click(screen.getByTestId("simulate-reorder"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Order rejected");
    expect(onReorder).toHaveBeenCalledWith(["c2", "c1"]);
    const blocks = screen.getAllByTestId(/subtask-c/);
    expect(blocks.map((block) => block.getAttribute("data-testid"))).toEqual([
      "subtask-c1",
      "subtask-c2",
    ]);
  });

  it("returns null when no children and no onAddSubtask", () => {
    const { container } = render(
      <SubtaskSection {...defaultProps} allTasks={[parentTask]} onAddSubtask={undefined} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("exposes collapse state and removes collapsed controls from the tab and AT tree", () => {
    render(<SubtaskSection {...defaultProps} />);

    const toggle = screen.getByRole("button", { name: /Sub-tasks/ });
    const contentId = toggle.getAttribute("aria-controls");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(contentId).toBeTruthy();
    expect(document.getElementById(contentId!)).toContainElement(screen.getByText("Child 1"));

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const retainedContent = document.getElementById(contentId!);
    expect(retainedContent).toHaveAttribute("hidden");
    expect(retainedContent).toContainElement(screen.getByText("Child 1"));
    expect(within(retainedContent!).queryByRole("button", { name: "Add sub-task" })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Child 1")).toBeInTheDocument();
  });

  it("renders progress bar when children exist", () => {
    const { container } = render(<SubtaskSection {...defaultProps} />);
    const progressBar = container.querySelector("[style*='width']");
    expect(progressBar).toBeTruthy();
  });

  it("handles no subtasks with add button", () => {
    render(<SubtaskSection {...defaultProps} allTasks={[parentTask]} onAddSubtask={vi.fn()} />);
    // Should show the section with add button
    expect(screen.getByText("Sub-tasks")).toBeTruthy();
    expect(screen.getByText("Add sub-task")).toBeTruthy();
  });
});
