import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("lucide-react", () => ({
  X: (props: any) => <svg data-testid="x-icon" {...props} />,
}));

import { Toast } from "../../../src/ui/components/Toast.js";

describe("Toast", () => {
  it("announces notifications politely", () => {
    render(<Toast message="Saved" onDismiss={vi.fn()} />);

    const toast = screen.getByRole("status");
    expect(toast.getAttribute("aria-live")).toBe("polite");
    expect(toast.getAttribute("aria-atomic")).toBe("true");
  });
});
