import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TaskList } from "../../src/ui/components/TaskList.js";
import type { Task } from "../../src/core/types.js";

function createTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "test-id-1",
    title: "Test task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    tags: [],
    sortOrder: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("TaskList", () => {
  it("renders tasks in a native list", () => {
    const tasks = [
      createTask({ id: "1", title: "Task one" }),
      createTask({ id: "2", title: "Task two" }),
    ];

    render(
      <TaskList tasks={tasks} onToggle={() => {}} onSelect={() => {}} selectedTaskId={null} />,
    );

    expect(screen.getByText("Task one")).toBeInTheDocument();
    expect(screen.getByText("Task two")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Tasks" });
    expect(list.tagName).toBe("UL");
    expect(Array.from(list.children).every((child) => child.tagName === "LI")).toBe(true);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows empty message when no tasks", () => {
    render(
      <TaskList
        tasks={[]}
        onToggle={() => {}}
        onSelect={() => {}}
        selectedTaskId={null}
        emptyMessage="Nothing here!"
      />,
    );

    expect(screen.getByText("Nothing here!")).toBeInTheDocument();
  });

  it("shows default empty message", () => {
    render(<TaskList tasks={[]} onToggle={() => {}} onSelect={() => {}} selectedTaskId={null} />);

    expect(screen.getByText("No tasks yet. Add one above!")).toBeInTheDocument();
  });

  it("calls onSelect when a task is clicked", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const tasks = [createTask({ id: "task-1", title: "Click me" })];

    render(
      <TaskList tasks={tasks} onToggle={() => {}} onSelect={onSelect} selectedTaskId={null} />,
    );

    await user.click(screen.getByText("Click me"));
    expect(onSelect).toHaveBeenCalledWith("task-1");
  });

  it("opens the explicitly named inline sub-task editor from the keyboard", async () => {
    const user = userEvent.setup();
    const parent = createTask({ id: "parent", title: "Keyboard parent" });
    const child = createTask({ id: "child", title: "Existing child", parentId: parent.id });

    render(
      <TaskList
        tasks={[parent, child]}
        onToggle={() => {}}
        onSelect={() => {}}
        selectedTaskId={null}
        onAddSubtask={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "Expand 1 sub-tasks for Keyboard parent" }),
    );
    const addButton = screen.getByRole("button", {
      name: "Add sub-task under Keyboard parent",
    });
    addButton.focus();
    await user.keyboard("{Enter}");

    const input = screen.getByRole("textbox", {
      name: "New sub-task title under Keyboard parent",
    });
    expect(input).toHaveAccessibleName("New sub-task title under Keyboard parent");
    expect(input).toHaveFocus();
  });

  it("highlights the selected task", () => {
    const tasks = [
      createTask({ id: "1", title: "Selected task" }),
      createTask({ id: "2", title: "Other task" }),
    ];

    const { container } = render(
      <TaskList tasks={tasks} onToggle={() => {}} onSelect={() => {}} selectedTaskId="1" />,
    );

    // The selected task's container should have the blue ring class
    const selectedItem = container.querySelector(".ring-1");
    expect(selectedItem).toBeInTheDocument();
    expect(selectedItem!.textContent).toContain("Selected task");
  });
});
