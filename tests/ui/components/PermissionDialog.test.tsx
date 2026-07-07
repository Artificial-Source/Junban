import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PermissionDialog } from "../../../src/ui/components/PermissionDialog.js";

describe("PermissionDialog", () => {
  it("traps initial focus in the dialog and cancels with Escape", () => {
    const onCancel = vi.fn();
    render(
      <PermissionDialog
        pluginName="Community Plugin"
        permissions={["task:read"]}
        onApprove={vi.fn()}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Plugin Permissions" })).toBeDefined();
    expect(screen.getByText("Cancel")).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("restores focus when unmounted", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open permission dialog";
    document.body.appendChild(trigger);
    trigger.focus();

    const { unmount } = render(
      <PermissionDialog
        pluginName="Community Plugin"
        permissions={["task:read"]}
        onApprove={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText("Cancel")).toHaveFocus();

    unmount();

    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
