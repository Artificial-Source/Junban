/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BottomNavBar } from "./BottomNavBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("BottomNavBar", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers all five targets, with Add as an action rather than a destination", () => {
    const onNavigate = vi.fn();
    const onAddTask = vi.fn();
    const onMenuOpen = vi.fn();
    act(() => {
      root.render(
        createElement(BottomNavBar, {
          currentView: "today",
          onNavigate,
          onAddTask,
          onMenuOpen,
        }),
      );
    });

    const targets = [...container.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>("a, button")];
    expect(targets.map((target) => target.getAttribute("aria-label") ?? target.textContent)).toEqual([
      "Inbox",
      "Today",
      "Add task",
      "Upcoming",
      "Open navigation menu",
    ]);
    expect(targets[1]?.getAttribute("aria-current")).toBe("page");
    expect(targets[2]?.tagName).toBe("BUTTON");
    expect(targets[2]?.className).toContain("min-h-[44px]");
    act(() => {
      for (const target of targets) target.click();
    });
    expect(onNavigate.mock.calls).toEqual([["inbox"], ["today"], ["upcoming"]]);
    expect(onAddTask).toHaveBeenCalledOnce();
    expect(onMenuOpen).toHaveBeenCalledOnce();
  });
});
