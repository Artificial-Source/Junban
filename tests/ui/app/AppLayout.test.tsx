import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../../src/ui/components/Sidebar.js", () => ({
  Sidebar: () => <nav aria-label="Sidebar" />,
}));

vi.mock("../../../src/ui/app/ViewRenderer.js", () => ({
  ViewRenderer: () => <section>Rendered view</section>,
}));

import { AppLayout } from "../../../src/ui/app/AppLayout.js";

function makeProps(overrides: Record<string, unknown> = {}) {
  const noop = vi.fn();
  return {
    currentView: "inbox",
    selectedProjectId: null,
    selectedRouteTaskId: null,
    selectedPluginViewId: null,
    selectedFilterId: null,
    tasks: [],
    projects: [],
    availableTags: [],
    hasLoaded: true,
    tagLoadState: { status: "ready", hasData: true, error: null },
    onRetryTags: noop,
    loading: false,
    loadError: null,
    refreshError: null,
    onRetryTasks: noop,
    sidebarCollapsed: false,
    onToggleSidebar: noop,
    panels: [],
    pluginViews: [],
    builtinPluginIds: new Set<string>(),
    savedFilters: [],
    projectTaskCounts: new Map<string, number>(),
    projectCompletedCounts: new Map<string, number>(),
    inboxTaskCount: 0,
    todayTaskCount: 0,
    isMobile: false,
    drawerOpen: false,
    setDrawerOpen: noop,
    multiSelectedIds: new Set<string>(),
    handleBulkComplete: noop,
    handleBulkDelete: noop,
    handleBulkMoveToProject: noop,
    handleBulkAddTag: noop,
    clearSelection: noop,
    selectedTask: null,
    selectedTaskIdx: -1,
    selectedTaskProjectName: "",
    visibleTasks: [],
    taskComments: [],
    taskActivity: [],
    commentsActivityLoadState: {
      status: "ready",
      hasData: true,
      error: null,
      scopeId: null,
    },
    onRetryCommentsActivity: noop,
    handleNavigate: noop,
    registerNavigationBlocker: () => noop,
    handleOpenSettings: noop,
    handleAddTask: noop,
    handleOpenVoice: noop,
    handleCreateTask: noop,
    handleToggleTask: noop,
    handleSelectTask: noop,
    handleUpdateTask: noop,
    handleDeleteTask: noop,
    handleMultiSelect: noop,
    handleReorder: noop,
    handleAddSubtask: noop,
    handleUpdateDueDate: noop,
    handleContextMenu: noop,
    handleCreateSection: noop,
    handleUpdateSection: noop,
    handleDeleteSection: noop,
    handleMoveTask: noop,
    handleCloseDetail: noop,
    handleIndent: noop,
    handleOutdent: noop,
    handleAddComment: noop,
    handleUpdateComment: noop,
    handleDeleteComment: noop,
    addTaskTrigger: 0,
    handleOpenSettingsTab: noop,
    setSearchOpen: noop,
    setProjectModalOpen: noop,
    appState: {},
    ...overrides,
  } as any;
}

describe("AppLayout accessibility semantics", () => {
  it("links the skip navigation control to the single focusable main landmark", () => {
    render(<AppLayout {...makeProps()} />);

    expect(screen.getByRole("link", { name: "Skip to main content" })).toHaveAttribute(
      "href",
      "#main-content",
    );
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
    expect(screen.getByRole("main")).toHaveAttribute("tabindex", "-1");
  });

  it("offers Retry when the initial task load fails", () => {
    const onRetryTasks = vi.fn();
    render(
      <AppLayout
        {...makeProps({
          hasLoaded: false,
          loadError: "network offline",
          onRetryTasks,
        })}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Could not load tasks: network offline");
    expect(screen.queryByText("Rendered view")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryTasks).toHaveBeenCalledOnce();
  });

  it("retains rendered content and surfaces a later refresh failure", () => {
    const onRetryTasks = vi.fn();
    render(
      <AppLayout
        {...makeProps({
          tasks: [{ id: "task-1", title: "Retained" }],
          refreshError: "read failed",
          onRetryTasks,
        })}
      />,
    );

    expect(screen.getByText("Rendered view")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Showing the last loaded snapshot");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryTasks).toHaveBeenCalledOnce();
  });

  it("moves focus to main content when the route changes", () => {
    const { rerender } = render(<AppLayout {...makeProps()} />);
    const main = screen.getByRole("main");
    expect(document.activeElement).toBe(main);

    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    rerender(<AppLayout {...makeProps({ currentView: "today" })} />);

    expect(document.activeElement).toBe(main);
    opener.remove();
  });

  it("moves focus when a full task route changes to another task", () => {
    const { rerender } = render(
      <AppLayout {...makeProps({ currentView: "task", selectedRouteTaskId: "task-before" })} />,
    );
    const main = screen.getByRole("main");
    const previousTaskControl = document.createElement("button");
    document.body.appendChild(previousTaskControl);
    previousTaskControl.focus();

    rerender(
      <AppLayout {...makeProps({ currentView: "task", selectedRouteTaskId: "task-after" })} />,
    );

    expect(main).toHaveFocus();
    previousTaskControl.remove();
  });
});
