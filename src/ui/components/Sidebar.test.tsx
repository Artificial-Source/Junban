import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogResponse } from "../api/client";
import type { AppRoute, NavigateTarget, View } from "../hooks/useRouting";

vi.mock("../plugins/contributions", () => ({
  PluginSidebarPanels: ({ collapsed = false }: { collapsed?: boolean }) =>
    collapsed
      ? null
      : createElement(
          "div",
          { "data-testid": "plugin-sidebar-panels" },
          "Plugin panel composition",
        ),
}));

import { Sidebar } from "./Sidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const catalog: CatalogResponse = {
  projects: [],
  sections: [],
  tags: [],
  templates: [],
  saved_filters: [],
  revision: 1,
};

describe("Sidebar", () => {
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

  function render(options?: {
    phase2VisualFixture?: boolean;
    currentView?: View;
    currentRoute?: AppRoute;
    onNavigate?: (target: NavigateTarget) => void;
    collapsed?: boolean;
  }) {
    act(() => {
      root.render(
        createElement(Sidebar, {
          currentView: options?.currentView ?? "today",
          currentRoute: options?.currentRoute ?? { name: "today" },
          onNavigate: options?.onNavigate ?? (() => {}),
          onAddTask: () => {},
          onSearch: () => {},
          collapsed: options?.collapsed ?? false,
          onToggleCollapsed: () => {},
          catalog,
          onOpenProjectModal: () => {},
          phase2VisualFixture: options?.phase2VisualFixture ?? false,
        }),
      );
    });
  }

  it("uses Phase 2 chrome only when the explicit fixture prop is enabled", () => {
    render({ phase2VisualFixture: false });
    expect(container.textContent).toContain("Calendar");
    expect(container.textContent).toContain("Workspace");
    const mobileFilters = container.querySelector('a[href="/filters"]');
    expect(mobileFilters?.closest('[class~="md:hidden"]')).toBeTruthy();

    render({ phase2VisualFixture: true });
    expect(container.textContent).toContain("Filters & Labels");
    expect(container.textContent).not.toContain("Calendar");
    expect(container.textContent).not.toContain("Workspace");
  });

  it("keeps AI Chat live in Workspace and navigates to ai-chat", () => {
    const onNavigate = vi.fn();
    render({ onNavigate });

    const aiLink = container.querySelector('a[href="/ai-chat"]');
    expect(aiLink?.textContent).toContain("AI Chat");
    expect(aiLink?.getAttribute("aria-disabled")).toBeNull();
    expect(aiLink?.getAttribute("aria-current")).toBeNull();

    act(() => {
      aiLink?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(onNavigate).toHaveBeenCalledWith("ai-chat");
  });

  it("marks AI Chat as the current page on the ai-chat route", () => {
    render({
      currentView: "ai-chat",
      currentRoute: { name: "ai-chat" },
    });

    const aiLink = container.querySelector('a[href="/ai-chat"]');
    expect(aiLink?.getAttribute("aria-current")).toBe("page");
    expect(aiLink?.className).toMatch(/bg-accent-action\/10/);
  });

  it("retains names and destinations when only the sidebar icons are shown", () => {
    render({ collapsed: true });
    expect(container.querySelector('button[aria-label="Add task"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Search"]')).not.toBeNull();
    expect(container.querySelector('a[aria-label="AI Chat"][href="/ai-chat"]')).not.toBeNull();
  });

  it("mounts plugin sidebar panels when expanded and omits them when collapsed", () => {
    render({ collapsed: false });
    expect(container.querySelector('[data-testid="plugin-sidebar-panels"]')).not.toBeNull();
    expect(container.textContent).toContain("Plugin panel composition");

    render({ collapsed: true });
    expect(container.querySelector('[data-testid="plugin-sidebar-panels"]')).toBeNull();
    expect(container.textContent).not.toContain("Plugin panel composition");
  });

  it("does not mount plugin sidebar panels in Phase 2 visual fixture chrome", () => {
    render({ phase2VisualFixture: true, collapsed: false });
    expect(container.querySelector('[data-testid="plugin-sidebar-panels"]')).toBeNull();
  });
});
