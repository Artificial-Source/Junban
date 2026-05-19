import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("lucide-react", () => ({
  AlertTriangle: (props: any) => <svg data-testid="alert-icon" {...props} />,
}));

import { ConfirmDialog } from "../../../src/ui/components/ConfirmDialog.js";

describe("ConfirmDialog", () => {
  it("links the dialog description to the message", () => {
    render(
      <ConfirmDialog
        open={true}
        title="Delete task?"
        message="This cannot be undone."
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-describedby")).toBe("confirm-dialog-message");
    expect(document.getElementById("confirm-dialog-message")?.textContent).toBe(
      "This cannot be undone.",
    );
  });
});
