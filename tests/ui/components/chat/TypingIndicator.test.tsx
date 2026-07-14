import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TypingIndicator } from "../../../../src/ui/components/chat/TypingIndicator.js";

describe("TypingIndicator", () => {
  it("announces one bounded polite status and hides its visual animation", () => {
    const { container } = render(<TypingIndicator />);

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("aria-atomic", "true");
    expect(status).toHaveTextContent("AI is preparing a response.");
    expect(status.textContent).toHaveLength(27);
    expect(container.querySelector(".typing-shimmer")?.parentElement).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });
});
