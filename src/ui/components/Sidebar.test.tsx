import { act, createElement, type ComponentProps } from "react";
import { CalendarCheck } from "lucide-react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogResponse } from "../api/client";
import type { AppRoute, NavigateTarget, View } from "../hooks/useRouting";

const prefs = vi.hoisted(() => ({
  favorite_views: [] as string[],
  visible_views: undefined as string[] | undefined,
  workflow: { filters_enabled: true },
}));
vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({ settings: prefs, saveSettings: vi.fn(), showToast: vi.fn() }),
}));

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
  project_progress: [],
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
    localStorage.clear();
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
    onToggleCollapsed?: () => void;
    catalog?: CatalogResponse;
    reviewActions?: ComponentProps<typeof Sidebar>["reviewActions"];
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
          onToggleCollapsed: options?.onToggleCollapsed ?? (() => {}),
          reviewActions: options?.reviewActions,
          catalog: options?.catalog ?? catalog,
          onOpenProjectModal: () => {},
          phase2VisualFixture: options?.phase2VisualFixture ?? false,
        }),
      );
    });
  }

  it("hides disabled views even when pinned, without hiding core navigation", () => {
    prefs.visible_views = [];
    prefs.favorite_views = ["matrix", "filters-labels"];
    prefs.workflow.filters_enabled = false;
    try {
      render();
      expect(container.querySelector('a[href="/matrix"]')).toBeNull();
      expect(container.querySelector('a[href="/filters"]')).toBeNull();
      expect(container.querySelector('a[aria-current="page"]')?.textContent).toContain("Today");
      expect(container.querySelector('a[href="/timeblocking"]')).not.toBeNull();
    } finally {
      prefs.visible_views = undefined;
      prefs.favorite_views = [];
      prefs.workflow.filters_enabled = true;
    }
  });

  it("shows pending count and completed fraction from the latest catalog, not project names", () => {
    const project = {
      id: "s",
      name: "Signals",
      color: "#305581",
      favorite: false,
      archived: false,
      view: "list" as const,
      created_at: "",
      updated_at: "",
      sort_order: 0,
    };
    const snapshot = { ...catalog, projects: [project] };
    render({
      catalog: { ...snapshot, project_progress: [{ project_id: "s", completed: 0, total: 2 }] },
    });
    expect(container.querySelector('[role="progressbar"]')?.textContent?.trim()).toBe("2");
    render({
      catalog: { ...snapshot, project_progress: [{ project_id: "s", completed: 1, total: 2 }] },
    });
    const bar = container.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuetext")).toBe("1 of 2 completed");
    expect(bar?.textContent?.trim()).toBe("1");
  });

  it("uses Phase 2 chrome only when the explicit fixture prop is enabled", () => {
    render({ phase2VisualFixture: false });
    expect(container.textContent).toContain("Calendar");
    expect(container.textContent).toContain("Workspace");
    expect(container.querySelector('a[href="/filters"]')).not.toBeNull();

    render({ phase2VisualFixture: true });
    expect(container.textContent).toContain("Filters & Labels");
    expect(container.textContent).not.toContain("Calendar");
    expect(container.textContent).not.toContain("Workspace");
  });

  it("keeps AI Assistant and keyboard shortcuts as real links", () => {
    const onNavigate = vi.fn();
    render({ onNavigate });

    const aiLink = container.querySelector('a[href="/ai-chat"]');
    expect(aiLink?.textContent).toContain("AI Assistant");
    expect(aiLink?.getAttribute("aria-disabled")).toBeNull();
    expect(aiLink?.getAttribute("aria-current")).toBeNull();
    expect(container.querySelector('a[href="/settings/keyboard"]')).not.toBeNull();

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
    expect(container.querySelector('button[aria-label="More views"]')).not.toBeNull();
    expect(container.querySelector('a[href="/ai-chat"]')?.closest("[hidden]")).not.toBeNull();
  });

  it("keeps More closed until the user opens it, expands on its deep links and launches enabled reviews", () => {
    const onReview = vi.fn();
    const reviewActions = [{ label: "Weekly Review", icon: CalendarCheck, onClick: onReview }];
    render({ reviewActions });
    const more = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "More views",
    )!;
    expect(more.getAttribute("aria-expanded")).toBe("false");
    render({
      currentView: "calendar",
      currentRoute: { name: "calendar" },
      reviewActions,
    });
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const calendar = container.querySelector('a[href="/calendar"]');
    expect(calendar?.getAttribute("aria-current")).toBe("page");
    const review = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Weekly Review",
    );
    act(() => review?.click());
    expect(onReview).toHaveBeenCalledOnce();
    act(() => more.click());
    expect(more.getAttribute("aria-expanded")).toBe("false");
    render();
    expect(more.getAttribute("aria-expanded")).toBe("false");
    render({
      currentView: "calendar",
      currentRoute: { name: "calendar" },
      reviewActions,
    });
    expect(more.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows More views as the user left it on the next visit", () => {
    const more = () =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "More views",
      )!;
    render();
    act(() => more().click());
    expect(more().getAttribute("aria-expanded")).toBe("true");

    act(() => root.unmount());
    root = createRoot(container);
    render();
    expect(more().getAttribute("aria-expanded")).toBe("true");

    act(() => more().click());
    act(() => root.unmount());
    root = createRoot(container);
    render();
    expect(more().getAttribute("aria-expanded")).toBe("false");
  });

  it("lets More expand a collapsed rail by keyboard-accessible button", () => {
    const expand = vi.fn();
    render({ collapsed: true, onToggleCollapsed: expand });
    const more = container.querySelector<HTMLButtonElement>('button[aria-label="More views"]');
    act(() => more?.click());
    expect(expand).toHaveBeenCalledOnce();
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
