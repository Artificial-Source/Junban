import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConfirmDialog } from "../../../src/ui/components/ConfirmDialog.js";

vi.mock("lucide-react", () => ({
  AlertTriangle: (props: any) => <svg data-testid="alert-icon" {...props} />,
}));

describe("ConfirmDialog", () => {
  it("traps focus, restores focus, and closes on Escape", () => {
    const onCancel = vi.fn();
    const opener = document.createElement("button");
    opener.textContent = "Opener";
    document.body.appendChild(opener);
    opener.focus();

    const { rerender } = render(
      <ConfirmDialog
        open={true}
        message="Delete this task?"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Are you sure?" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby", "confirm-dialog-title");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(document.activeElement).toBe(confirm);

    confirm.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(cancel);

    cancel.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(confirm);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();

    rerender(
      <ConfirmDialog
        open={false}
        message="Delete this task?"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
