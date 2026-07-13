import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatTaskCard } from "../../../src/ui/components/ChatTaskCard.js";

const task = {
  id: "task-1",
  title: "Keyboard-safe chat task",
  status: "pending",
  priority: 2,
  dueDate: "2026-07-13T00:00:00.000Z",
};

describe("ChatTaskCard", () => {
  it("renders open and completion actions as sibling buttons", () => {
    const { container } = render(
      <ChatTaskCard task={task} onClick={vi.fn()} onComplete={vi.fn()} />,
    );

    const open = screen.getByRole("button", { name: "Open task: Keyboard-safe chat task" });
    const complete = screen.getByRole("button", {
      name: "Complete task: Keyboard-safe chat task",
    });

    expect(open.parentElement).toBe(complete.parentElement);
    expect(open).not.toContainElement(complete);
    expect(container.querySelector("button button")).toBeNull();
    expect(complete).toHaveClass("h-6", "w-6");
  });

  it("supports independent keyboard activation for both optional actions", () => {
    const onClick = vi.fn();
    const onComplete = vi.fn();
    render(<ChatTaskCard task={task} onClick={onClick} onComplete={onComplete} />);

    fireEvent.click(screen.getByRole("button", { name: "Complete task: Keyboard-safe chat task" }));
    expect(onComplete).toHaveBeenCalledWith("task-1");
    expect(onClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Open task: Keyboard-safe chat task" }));
    expect(onClick).toHaveBeenCalledWith("task-1");
  });
});
