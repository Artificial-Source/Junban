import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useFocusTrap } from "../../../src/ui/hooks/useFocusTrap.js";

function TrapHarness({ active }: { active: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap(ref, active);
  return active ? (
    <div ref={ref} role="dialog" aria-modal="true">
      <button>First</button>
      <button data-autofocus>Autofocus</button>
      <button>Last</button>
    </div>
  ) : null;
}

function TabIndexHarness({ active }: { active: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFocusTrap(ref, active);
  return active ? (
    <div ref={ref} role="dialog" aria-modal="true">
      <button data-autofocus>First</button>
      <button tabIndex={-1}>Programmatic only</button>
    </div>
  ) : null;
}

describe("useFocusTrap", () => {
  it("focuses the autofocus target, cycles Tab, and restores previous focus", () => {
    const { rerender } = render(
      <>
        <button>Opener</button>
        <TrapHarness active={false} />
      </>,
    );
    const opener = screen.getByRole("button", { name: "Opener" });
    opener.focus();

    rerender(
      <>
        <button>Opener</button>
        <TrapHarness active={true} />
      </>,
    );

    const first = screen.getByRole("button", { name: "First" });
    const autofocus = screen.getByRole("button", { name: "Autofocus" });
    const last = screen.getByRole("button", { name: "Last" });
    expect(document.activeElement).toBe(autofocus);

    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    rerender(
      <>
        <button>Opener</button>
        <TrapHarness active={false} />
      </>,
    );
    expect(document.activeElement?.textContent).toBe("Opener");
  });

  it("excludes tabindex -1 controls from the tab cycle", () => {
    render(<TabIndexHarness active={true} />);

    const first = screen.getByRole("button", { name: "First" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(first);
  });
});
