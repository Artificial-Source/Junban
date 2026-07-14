import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("lucide-react", () => ({
  Pencil: (props: any) => <svg data-testid="pencil-icon" {...props} />,
}));

vi.mock("../../../src/ui/components/chat/MarkdownMessage.js", () => ({
  MarkdownMessage: ({ content }: { content: string }) => (
    <div data-testid="markdown-preview">{content}</div>
  ),
}));

import { TaskDetailDescription } from "../../../src/ui/components/task-detail/TaskDetailDescription.js";

const failedOutcome = {
  state: "failed" as const,
  operation: "tasks.update" as const,
  committed: false as const,
  message: "Description rejected",
  retryable: true,
};

describe("TaskDetailDescription", () => {
  it("preserves a dirty draft and local error through a same-task refresh", async () => {
    const onDescriptionChange = vi.fn().mockResolvedValue(failedOutcome);
    const { rerender } = render(
      <TaskDetailDescription
        taskId="task-1"
        description="Committed description"
        onDescriptionChange={onDescriptionChange}
      />,
    );

    fireEvent.click(screen.getByTestId("markdown-preview"));
    const editor = screen.getByRole("textbox", { name: "Description" });
    fireEvent.change(editor, { target: { value: "Keep this description draft" } });
    fireEvent.blur(editor);

    expect(await screen.findByRole("alert")).toHaveTextContent("Description rejected");
    await waitFor(() => expect(editor).toHaveFocus());

    rerender(
      <TaskDetailDescription
        taskId="task-1"
        description="Metadata refresh description"
        onDescriptionChange={onDescriptionChange}
      />,
    );

    expect(editor).toHaveValue("Keep this description draft");
    expect(screen.getByRole("alert")).toHaveTextContent("Description rejected");
  });

  it("synchronizes a clean committed field and resets the workflow for a new task", () => {
    const onDescriptionChange = vi.fn();
    const { rerender } = render(
      <TaskDetailDescription
        taskId="task-1"
        description="First committed value"
        onDescriptionChange={onDescriptionChange}
      />,
    );

    rerender(
      <TaskDetailDescription
        taskId="task-1"
        description="Refreshed committed value"
        onDescriptionChange={onDescriptionChange}
      />,
    );
    expect(screen.getByText("Refreshed committed value")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("markdown-preview"));
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
      target: { value: "Dirty first-task draft" },
    });

    rerender(
      <TaskDetailDescription
        taskId="task-2"
        description="Second task value"
        onDescriptionChange={onDescriptionChange}
      />,
    );
    expect(screen.queryByRole("textbox", { name: "Description" })).not.toBeInTheDocument();
    expect(screen.getByText("Second task value")).toBeInTheDocument();
  });
});
