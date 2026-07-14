import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Task } from "../../../src/core/types.js";

const setActivatorNodeRef = vi.fn();
const dragKeyDown = vi.fn();

vi.mock("lucide-react", () => ({
  Check: (props: any) => <svg data-testid="check-icon" {...props} />,
  GripVertical: (props: any) => <svg data-testid="grip-icon" {...props} />,
  ArrowRight: (props: any) => <svg data-testid="arrow-icon" {...props} />,
}));

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: { tabIndex: 0, "aria-roledescription": "sortable" },
    listeners: { onKeyDown: dragKeyDown },
    setNodeRef: vi.fn(),
    setActivatorNodeRef,
    transform: null,
    transition: undefined,
  }),
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: { Transform: { toString: () => undefined } },
}));

import {
  SortableSubtaskBlock,
  type SubtaskBlockProps,
} from "../../../src/ui/components/SubtaskBlock.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "child-1",
    title: "Accessible child",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: "parent",
    remindAt: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function applied(task = makeTask()) {
  return {
    state: "durably-acknowledged" as const,
    operation: "tasks.complete" as const,
    committed: true as const,
    durablyAcknowledged: true as const,
    value: task,
  };
}

function props(overrides: Partial<SubtaskBlockProps> = {}): SubtaskBlockProps {
  return {
    task: makeTask(),
    isEditing: false,
    editTitle: "",
    isFocused: false,
    onEditTitleChange: vi.fn(),
    onStartEdit: vi.fn(),
    onSaveEdit: vi.fn().mockResolvedValue(applied()),
    onCancelEdit: vi.fn(),
    onToggle: vi.fn().mockResolvedValue(applied()),
    onSelect: vi.fn(),
    ...overrides,
  };
}

describe("SubtaskBlock", () => {
  it("uses task-named sibling buttons and a dedicated keyboard drag activator", () => {
    const onStartEdit = vi.fn();
    const onSelect = vi.fn();
    render(<SortableSubtaskBlock {...props({ onStartEdit, onSelect })} />);

    const move = screen.getByRole("button", { name: "Reorder sub-task Accessible child" });
    const complete = screen.getByRole("button", { name: "Complete sub-task: Accessible child" });
    const edit = screen.getByRole("button", { name: "Edit sub-task: Accessible child" });
    const open = screen.getByRole("button", { name: "Open sub-task: Accessible child" });

    expect(move.parentElement).toBe(complete.parentElement);
    expect(open.parentElement).toBe(complete.parentElement);
    expect(edit).toHaveTextContent("Accessible child");
    expect(document.querySelector("span[onclick]")).toBeNull();
    for (const control of [move, complete, open]) {
      expect(control.className).toMatch(/h-6/);
      expect(control.className).toMatch(/w-6/);
      expect(control.className).toContain("focus-visible:ring-2");
    }
    expect(move.className).toContain("group-focus-within/subtask:opacity-100");
    expect(open.className).toContain("group-focus-within/subtask:opacity-100");
    expect(setActivatorNodeRef).toHaveBeenCalledWith(move);

    fireEvent.keyDown(move, { key: " " });
    expect(dragKeyDown).toHaveBeenCalled();
    fireEvent.click(edit);
    fireEvent.click(open);
    expect(onStartEdit).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("child-1");
  });

  it("awaits completion, suppresses repeat activation, and restores retry focus on failure", async () => {
    const save = deferred<{
      state: "failed";
      operation: "tasks.complete";
      committed: false;
      message: string;
      retryable: true;
    }>();
    const onToggle = vi.fn().mockReturnValue(save.promise);
    render(<SortableSubtaskBlock {...props({ onToggle })} />);
    const complete = screen.getByRole("button", { name: "Complete sub-task: Accessible child" });

    fireEvent.click(complete);
    fireEvent.click(complete);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(complete).toBeDisabled();
    expect(complete).toHaveAttribute("aria-busy", "true");

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        message: "Child completion rejected",
        retryable: true,
      }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Child completion rejected");
    expect(complete).not.toBeDisabled();
    await waitFor(() => expect(complete).toHaveFocus());
  });
});
