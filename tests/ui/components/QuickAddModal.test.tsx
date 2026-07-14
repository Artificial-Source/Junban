import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QuickAddModal } from "../../../src/ui/components/QuickAddModal.js";

// Mock TaskInput since it has complex deps
vi.mock("../../../src/ui/components/TaskInput.js", () => ({
  TaskInput: ({
    onSubmit,
    placeholder,
    autoFocus,
  }: {
    onSubmit: (v: unknown) => void;
    placeholder?: string;
    autoFocus?: boolean;
  }) => (
    <input
      data-testid="task-input"
      data-autofocus={autoFocus ? "true" : undefined}
      placeholder={placeholder}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          onSubmit({
            title: (e.target as HTMLInputElement).value,
            priority: null,
            tags: [],
            projectId: null,
            dueDate: null,
            recurrence: null,
          });
        }
      }}
    />
  ),
}));

describe("QuickAddModal", () => {
  it("renders nothing when closed", () => {
    const { container } = render(
      <QuickAddModal open={false} onClose={vi.fn()} onCreateTask={vi.fn()} />,
    );
    expect(container.firstElementChild).toBeNull();
  });

  it("renders when open and focuses the task input", () => {
    render(<QuickAddModal open={true} onClose={vi.fn()} onCreateTask={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Quick Add" })).toBeDefined();
    const input = screen.getByTestId("task-input");
    expect(input).toBeDefined();
    expect(input).toHaveFocus();
  });

  it("calls onClose when Escape is pressed", () => {
    const onClose = vi.fn();
    render(<QuickAddModal open={true} onClose={onClose} onCreateTask={vi.fn()} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when close button is clicked", () => {
    const onClose = vi.fn();
    render(<QuickAddModal open={true} onClose={onClose} onCreateTask={vi.fn()} />);
    const closeBtn = screen.getByLabelText("Close quick add");
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("returns focus to the previously focused element when closed", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open quick add";
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender } = render(
      <QuickAddModal open={true} onClose={vi.fn()} onCreateTask={vi.fn()} />,
    );
    expect(screen.getByTestId("task-input")).toHaveFocus();

    rerender(<QuickAddModal open={false} onClose={vi.fn()} onCreateTask={vi.fn()} />);

    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("calls onClose when backdrop is clicked", () => {
    const onClose = vi.fn();
    const { container } = render(
      <QuickAddModal open={true} onClose={onClose} onCreateTask={vi.fn()} />,
    );
    // Click the backdrop overlay (root div)
    const overlay = container.firstElementChild!;
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onCreateTask and onClose on submit", () => {
    const onClose = vi.fn();
    const onCreateTask = vi.fn();
    render(<QuickAddModal open={true} onClose={onClose} onCreateTask={onCreateTask} />);
    const input = screen.getByTestId("task-input");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCreateTask).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the modal open on a rejected create and closes for a known applied pending create", async () => {
    const onClose = vi.fn();
    const onCreateTask = vi
      .fn()
      .mockResolvedValueOnce({
        state: "failed",
        operation: "tasks.create",
        committed: false,
        message: "Create rejected",
        retryable: true,
      })
      .mockResolvedValueOnce({
        state: "committed-persistence-pending",
        operation: "tasks.create",
        committed: true,
        durablyAcknowledged: false,
        message: "Recovery pending",
        retryable: true,
      });
    render(<QuickAddModal open={true} onClose={onClose} onCreateTask={onCreateTask} />);
    const input = screen.getByTestId("task-input");

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onCreateTask).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Quick Add" })).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onCreateTask).toHaveBeenCalledTimes(2);
  });
});
