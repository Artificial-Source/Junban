import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChordIndicator } from "../hooks/useKeyboardShortcuts";

describe("ChordIndicator", () => {
  it("renders nothing when no chord is pending", () => {
    const markup = renderToStaticMarkup(<ChordIndicator chord={{ pending: null }} />);
    expect(markup).toBe("");
  });

  it("renders the pending chord key", () => {
    const markup = renderToStaticMarkup(<ChordIndicator chord={{ pending: "g" }} />);
    expect(markup).toContain("g…");
  });
});
