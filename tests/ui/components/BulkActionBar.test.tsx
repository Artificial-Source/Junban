import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BulkActionBar } from "../../../src/ui/components/BulkActionBar.js";

const failed = {
  state: "failed" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: false as const,
  message: "Bulk update rejected",
  retryable: true,
};

const applied = {
  state: "durably-acknowledged" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: true as const,
  durablyAcknowledged: true as const,
  value: [],
};

function props() {
  return {
    selectedCount: 2,
    onCompleteAll: vi.fn().mockResolvedValue(applied),
    onDeleteAll: vi.fn().mockResolvedValue(applied),
    onMoveToProject: vi.fn().mockResolvedValue(applied),
    onAddTag: vi.fn().mockResolvedValue(applied),
    onClear: vi.fn(),
    projects: [{ id: "p1", name: "Work" }] as any,
  };
}

describe("BulkActionBar mutation outcomes", () => {
  it("keeps the project menu, selection surface, and focus on a rejected move", async () => {
    const input = props();
    input.onMoveToProject.mockResolvedValueOnce(failed);
    render(<BulkActionBar {...input} />);

    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    const project = screen.getByRole("button", { name: "Work" });
    fireEvent.click(project);

    expect(await screen.findByRole("alert")).toHaveTextContent("Bulk update rejected");
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Work" })).toBeInTheDocument();
    expect(project).toHaveFocus();
  });

  it("retains a failed tag draft and suppresses duplicate activation while pending", async () => {
    let resolveTag!: (value: typeof failed) => void;
    const input = props();
    input.onAddTag.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTag = resolve;
        }),
    );
    render(<BulkActionBar {...input} />);

    fireEvent.click(screen.getByRole("button", { name: "Tag" }));
    const tagInput = screen.getByPlaceholderText("Tag name");
    fireEvent.change(tagInput, { target: { value: "important" } });
    fireEvent.submit(tagInput.closest("form")!);
    fireEvent.submit(tagInput.closest("form")!);
    expect(input.onAddTag).toHaveBeenCalledTimes(1);
    expect(tagInput).toBeDisabled();

    resolveTag(failed);
    expect(await screen.findByRole("alert")).toHaveTextContent("Bulk update rejected");
    expect(screen.getByPlaceholderText("Tag name")).toHaveValue("important");
    await waitFor(() => expect(screen.getByPlaceholderText("Tag name")).toHaveFocus());
  });
});
