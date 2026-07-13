import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const executePluginCommand = vi.hoisted(() => vi.fn());
vi.mock("../../../src/ui/api/index.js", () => ({
  api: { executePluginCommand },
}));

import { StructuredContentRenderer } from "../../../src/ui/components/StructuredContentRenderer.js";

describe("StructuredContentRenderer plugin commands", () => {
  it("catches async command rejection and offers an accessible retry", async () => {
    executePluginCommand
      .mockRejectedValueOnce(new Error("async command failed"))
      .mockResolvedValueOnce(undefined);
    render(
      <StructuredContentRenderer
        content={{
          layout: "stack",
          elements: [{ type: "button", label: "Run command", commandId: "plugin:async" }],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Run command" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("try again");
    fireEvent.click(screen.getByRole("button", { name: "Retry command" }));

    await vi.waitFor(() => expect(executePluginCommand).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
