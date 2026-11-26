/**
 * P2-A11Y-006: SearchModal combobox accessible name.
 */
import { act, createElement, Fragment, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchModal } from "./SearchModal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../hooks/useFocusTrap", () => ({
  useFocusTrap: () => {},
}));

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({ catalog: { projects: [], tags: [], sections: [], templates: [] } }),
}));

vi.mock("../api/client", () => ({
  listTasks: vi.fn(async () => ({ tasks: [], revision: 1 })),
}));

let container: HTMLDivElement;
let root: Root;

function render(ui: ReactElement) {
  act(() => {
    root.render(ui);
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("SearchModal accessibility (P2-A11Y-006)", () => {
  it("labels the combobox and associates each search surface with its own results", () => {
    const props = { isOpen: true, onClose: () => {}, onSelectTask: () => {} };
    render(
      createElement(
        Fragment,
        null,
        createElement(SearchModal, props),
        createElement(SearchModal, { ...props, page: true }),
      ),
    );

    const comboboxes = [...container.querySelectorAll('[role="combobox"]')];
    const results = [...container.querySelectorAll('[role="listbox"]')];
    expect(comboboxes).toHaveLength(2);
    expect(results).toHaveLength(2);
    expect(results[0].id).not.toBe(results[1].id);
    for (const [index, combobox] of comboboxes.entries()) {
      expect(combobox.getAttribute("aria-label")).toBe("Search tasks");
      const controlledId = combobox.getAttribute("aria-controls");
      expect(controlledId).toBeTruthy();
      expect(document.getElementById(controlledId!)).toBe(results[index]);
    }
  });
});
