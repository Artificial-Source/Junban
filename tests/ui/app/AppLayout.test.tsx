import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: {
      feature_filters_labels: "true",
      sidebar_favorite_views: "today",
      sidebar_section_order: "",
      sidebar_nav_order: "",
    },
    updateSetting: vi.fn(),
  }),
}));

const appLayoutFixtures = vi.hoisted(() => {
  let taskTitles: string[] = [];
  return {
    getTaskTitles: () => taskTitles,
    setTaskTitles: (nextTitles: string[]) => {
      taskTitles = nextTitles;
    },
  };
});

vi.mock("../../../src/ui/app/ViewRenderer.js", () => ({
  ViewRenderer: () => (
    <section>
      <h1>Rendered view</h1>
      {appLayoutFixtures.getTaskTitles().map((title) => (
        <button
          key={title}
          type="button"
          data-task-focus-control
          data-task-id={title.toLowerCase().replaceAll(" ", "-")}
          aria-label={`Task: ${title}`}
        >
          {title}
        </button>
      ))}
    </section>
  ),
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

type BulkActionName = "complete" | "delete" | "move" | "tag";

const acknowledgedBulkOutcome = {
  state: "durably-acknowledged" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: true as const,
  durablyAcknowledged: true as const,
  value: [],
};

const pendingBulkOutcome = {
  state: "committed-persistence-pending" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: true as const,
  durablyAcknowledged: false as const,
  value: [],
  message: "Applied; persistence is pending",
  retryable: true as const,
};

function BulkFocusHarness({
  action,
  outcome = acknowledgedBulkOutcome,
  onRun,
}: {
  action: BulkActionName;
  outcome?: typeof acknowledgedBulkOutcome | typeof pendingBulkOutcome;
  onRun: () => void;
}) {
  const [selectedIds, setSelectedIds] = useState(() => new Set(["selected-task"]));
  const [tasks, setTasks] = useState([{ id: "selected-task" }, { id: "remaining-task" }]);

  const apply = async () => {
    onRun();
    const nextTitles = action === "delete" ? [] : ["Remaining task"];
    appLayoutFixtures.setTaskTitles(nextTitles);
    setTasks(nextTitles.map((title) => ({ id: title.toLowerCase().replaceAll(" ", "-") })));
    setSelectedIds(new Set());
    return outcome;
  };

  return (
    <AppLayout
      {...makeProps({
        tasks,
        multiSelectedIds: selectedIds,
        projects: [{ id: "work", name: "Work" }],
        handleBulkComplete: action === "complete" ? apply : vi.fn(),
        handleBulkDelete: action === "delete" ? apply : vi.fn(),
        handleBulkMoveToProject: action === "move" ? apply : vi.fn(),
        handleBulkAddTag: action === "tag" ? apply : vi.fn(),
      })}
    />
  );
}

function expectSafeFocus(target: HTMLElement) {
  expect(target).toHaveFocus();
  expect(target.isConnected).toBe(true);
  expect(target).not.toBe(document.body);
  expect(target.closest('[hidden], [aria-hidden="true"], [inert]')).toBeNull();
}

describe("AppLayout accessibility semantics", () => {
  beforeEach(() => {
    appLayoutFixtures.setTaskTitles([]);
  });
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

  it("keeps desktop and mounted mobile sidebar disclosures scoped to their own DOM", async () => {
    const parentProject = {
      id: "project-parent",
      name: "Work",
      color: "#3b82f6",
      icon: null,
      parentId: null,
      isFavorite: true,
      viewStyle: "list",
      sortOrder: 0,
      archived: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const childProject = {
      ...parentProject,
      id: "project-child",
      name: "Launch",
      parentId: parentProject.id,
      isFavorite: false,
    };

    render(
      <AppLayout
        {...makeProps({
          isMobile: true,
          drawerOpen: true,
          projects: [parentProject, childProject],
          savedFilters: [{ id: "custom", name: "Custom", query: "tag:custom" }],
          pluginViews: [
            {
              id: "community",
              name: "Community",
              icon: "puzzle",
              slot: "navigation",
              contentType: "react",
              pluginId: "community",
            },
          ],
        })}
      />,
    );

    await waitFor(() =>
      expect(screen.getAllByRole("complementary", { name: "Main navigation" })).toHaveLength(2),
    );
    const sidebars = screen.getAllByRole("complementary", { name: "Main navigation" });
    const allIds = new Set<string>();

    for (const sidebar of sidebars) {
      for (const name of ["Favorite Views", "Favorites", "My Projects", "My Views", "Tools"]) {
        const controlsId = within(sidebar)
          .getByRole("button", { name })
          .getAttribute("aria-controls");
        expect(controlsId).toBeTruthy();
        expect(
          Array.from(sidebar.querySelectorAll<HTMLElement>("[id]")).some(
            (region) => region.id === controlsId,
          ),
        ).toBe(true);
        expect(allIds.has(controlsId!)).toBe(false);
        allIds.add(controlsId!);
      }
    }
  });

  it.each([
    ["complete", "Complete", false, false],
    ["delete", "Delete", true, false],
    ["move", "Work", false, true],
    ["tag", "New tag", false, false],
  ] as const)(
    "restores stable focus after an applied bulk %s unmounts its action bar",
    async (action, targetName, expectsMain, persistencePending) => {
      const user = userEvent.setup();
      const onRun = vi.fn();
      appLayoutFixtures.setTaskTitles(["Selected task", "Remaining task"]);
      render(
        <BulkFocusHarness
          action={action}
          outcome={persistencePending ? pendingBulkOutcome : acknowledgedBulkOutcome}
          onRun={onRun}
        />,
      );

      if (action === "move") {
        const move = await screen.findByRole("button", { name: "Move" });
        move.focus();
        expect(move).toHaveFocus();
        await user.keyboard("{Enter}");
        const project = screen.getByRole("button", { name: targetName });
        project.focus();
        expect(project).toHaveFocus();
        await user.keyboard("{Enter}");
      } else if (action === "tag") {
        const tag = await screen.findByRole("button", { name: "Tag" });
        tag.focus();
        expect(tag).toHaveFocus();
        await user.keyboard("{Enter}");
        const input = screen.getByPlaceholderText("Tag name");
        await waitFor(() => expect(input).toHaveFocus());
        await user.type(input, targetName);
        await user.keyboard("{Enter}");
      } else {
        const target = await screen.findByRole("button", { name: targetName });
        target.focus();
        expect(target).toHaveFocus();
        await user.keyboard("{Enter}");
      }

      await waitFor(() => expect(screen.queryByText("1 selected")).not.toBeInTheDocument());
      expect(onRun).toHaveBeenCalledOnce();
      if (expectsMain) {
        expect(screen.queryByRole("button", { name: /^Task:/ })).not.toBeInTheDocument();
        expectSafeFocus(screen.getByRole("main"));
      } else {
        expectSafeFocus(screen.getByRole("button", { name: "Task: Remaining task" }));
      }
    },
  );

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
