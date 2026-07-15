import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../src/core/types.js";

const appMocks = vi.hoisted(() => ({
  handleCloseDetail: vi.fn(),
  handleSelectTask: vi.fn(),
  handleUpdateTask: vi.fn(),
  keyboardOptions: null as null | {
    enabled: boolean;
    onSelect: (id: string) => void;
    onOpen: (id: string) => void;
  },
  shortcutArgs: [] as unknown[],
  reminderOptions: null as null | {
    onToast: (task: { id: string; title: string }) => void;
  },
  showToast: vi.fn(),
  navigationBlockers: new Set<() => boolean>(),
  admittedNavigation: vi.fn(),
  bulkMutationPending: false,
  bulkActionRecovery: null as null | {
    message: string;
    actionLabel: string;
  },
  retryBulkAction: vi.fn(),
  onboardingMarkerLoadState: { status: "ready", error: null } as {
    status: "ready" | "error";
    error: string | null;
  },
  onboardingMarkerRetryPending: false,
  retryOnboardingMarker: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("../../src/ui/app/AppProviders.js", async () => {
  const { RecoveryNoticeProvider } = await import("../../src/ui/context/RecoveryNoticeContext.js");
  return {
    AppProviders: ({ children }: { children: React.ReactNode }) => (
      <RecoveryNoticeProvider>{children}</RecoveryNoticeProvider>
    ),
  };
});

vi.mock("../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { confirm_delete: "false" },
    authoritativeSettings: {},
    refreshSettings: vi.fn().mockResolvedValue({}),
  }),
}));

const task = {
  id: "task-1",
  title: "Guarded task",
  description: null,
  status: "pending",
  priority: 2,
  dueDate: null,
  dueTime: false,
  completedAt: null,
  projectId: null,
  recurrence: null,
  parentId: null,
  remindAt: null,
  estimatedMinutes: null,
  actualMinutes: null,
  deadline: null,
  isSomeday: false,
  sectionId: null,
  dreadLevel: null,
  tags: [],
  sortOrder: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} satisfies Task;
const nextTask = { ...task, id: "task-2", title: "Next task" } satisfies Task;

vi.mock("../../src/ui/hooks/useRouting.js", () => ({
  useRouting: () => {
    const navigationIsBlocked = () =>
      Array.from(appMocks.navigationBlockers).some((blocker) => blocker());
    return {
      currentView: "inbox",
      selectedProjectId: null,
      selectedRouteTaskId: null,
      selectedPluginViewId: null,
      selectedFilterId: null,
      settingsTab: "general",
      focusModeOpen: false,
      setFocusModeOpen: vi.fn(),
      handleNavigate: (view: string, id?: string) => {
        if (!navigationIsBlocked()) appMocks.admittedNavigation(view, id);
      },
      navigationIsBlocked,
      registerNavigationBlocker: (blocker: () => boolean) => {
        appMocks.navigationBlockers.add(blocker);
        return () => {
          appMocks.navigationBlockers.delete(blocker);
        };
      },
      openSettingsTab: vi.fn(),
    };
  },
}));

vi.mock("../../src/ui/app/useAppState.js", () => ({
  useAppState: () => ({
    featureSettings: { feature_chords: "true", feature_comments: "false" },
    projects: [],
    projectLoadState: { status: "ready", hasData: true, error: null },
    state: {
      tasks: [task, nextTask],
      loading: false,
      hasLoaded: true,
      loadError: null,
      refreshError: null,
    },
    refreshTasks: vi.fn(),
    availableTags: [],
    tagLoadState: { status: "ready", hasData: true, error: null },
    savedFilters: [],
    savedFiltersLoadState: { status: "ready", hasData: true, error: null },
    savedFiltersRetryPending: false,
    retrySavedFilters: vi.fn().mockResolvedValue(true),
    sections: [],
    sectionLoadState: { status: "ready", hasData: true, error: null, scopeId: null },
    taskComments: [],
    taskActivity: [],
    commentsActivityLoadState: {
      status: "ready",
      hasData: true,
      error: null,
      scopeId: "task-1",
    },
    blockedTaskIds: new Set<string>(),
    visibleTasks: [task, nextTask],
    inboxTaskCount: 2,
    todayTaskCount: 0,
    projectTaskCounts: new Map(),
    projectCompletedCounts: new Map(),
    commandPaletteOpen: false,
    setCommandPaletteOpen: vi.fn(),
    sidebarCollapsed: false,
    setSidebarCollapsed: vi.fn(),
    isMobile: false,
    playSound: vi.fn(),
    drawerOpen: false,
    setDrawerOpen: vi.fn(),
    settingsOpen: false,
    setSettingsOpen: vi.fn(),
    templateSelectorOpen: false,
    setTemplateSelectorOpen: vi.fn(),
    addTaskTrigger: 0,
    setAddTaskTrigger: vi.fn(),
    searchOpen: false,
    setSearchOpen: vi.fn(),
    projectModalOpen: false,
    setProjectModalOpen: vi.fn(),
    quickAddOpen: false,
    setQuickAddOpen: vi.fn(),
    extractTasksOpen: false,
    setExtractTasksOpen: vi.fn(),
    onboardingOpen: false,
    setOnboardingOpen: vi.fn(),
    onboardingMarkerLoadState: appMocks.onboardingMarkerLoadState,
    onboardingMarkerRetryPending: appMocks.onboardingMarkerRetryPending,
    retryOnboardingMarker: appMocks.retryOnboardingMarker,
    undo: vi.fn(),
    redo: vi.fn(),
    toast: null,
    dismissToast: vi.fn(),
    setToastActionPending: vi.fn(),
    showToast: appMocks.showToast,
    pluginCommands: [],
    panels: [],
    pluginViews: [],
    executeCommand: vi.fn(),
    builtinPluginIds: new Set<string>(),
    fetchProjects: vi.fn(),
    fetchTags: vi.fn(),
    fetchSections: vi.fn(),
    fetchCommentsAndActivity: vi.fn(),
    setTaskComments: vi.fn(),
    setTaskActivity: vi.fn(),
  }),
}));

vi.mock("../../src/ui/hooks/useTaskHandlers.js", () => ({
  useTaskHandlers: () => ({
    selectedTaskId: task.id,
    setSelectedTaskId: vi.fn(),
    selectedTask: task,
    handleCreateTask: vi.fn(),
    handleToggleTask: vi.fn(),
    handleSelectTask: appMocks.handleSelectTask,
    handleCloseDetail: appMocks.handleCloseDetail,
    handleUpdateTask: appMocks.handleUpdateTask,
    handleDeleteTask: vi.fn(),
    handleUpdateDueDate: vi.fn(),
    handleAddSubtask: vi.fn(),
    handleIndent: vi.fn(),
    handleOutdent: vi.fn(),
    handleReorder: vi.fn(),
  }),
}));

vi.mock("../../src/ui/app/useAppHandlers.js", async () => {
  const { useEffect } = await vi.importActual<typeof import("react")>("react");
  return {
    useAppHandlers: ({ handleSelectTask }: { handleSelectTask: (id: string) => void }) => {
      useEffect(() => {
        const listener = (event: Event) => {
          const taskId = (event as CustomEvent<{ taskId?: string }>).detail?.taskId;
          if (taskId) handleSelectTask(taskId);
        };
        window.addEventListener("junban:open-task-detail", listener);
        return () => window.removeEventListener("junban:open-task-detail", listener);
      }, [handleSelectTask]);
      return {
        handleDuplicateTask: vi.fn(),
        handleCopyTaskLink: vi.fn(),
        handleNavigate: vi.fn(),
        handleAddTask: vi.fn(),
        handleOpenVoice: vi.fn(),
        handleCreateSection: vi.fn(),
        handleUpdateSection: vi.fn(),
        handleDeleteSection: vi.fn(),
        handleMoveTask: vi.fn(),
        handleAddComment: vi.fn(),
        handleUpdateComment: vi.fn(),
        handleDeleteComment: vi.fn(),
        handleCreateProject: vi.fn(),
        handleExtractedTasksCreate: vi.fn(),
      };
    },
  };
});

vi.mock("../../src/ui/app/TaskContextMenu.js", () => ({
  useTaskContextMenu: () => ({
    contextMenu: null,
    setContextMenu: vi.fn(),
    contextMenuItems: [],
    customDatePicker: null,
    setCustomDatePicker: vi.fn(),
    handleContextMenu: vi.fn(),
  }),
}));

vi.mock("../../src/ui/hooks/useMultiSelect.js", () => ({
  useMultiSelect: () => ({
    selectedIds: new Set<string>(),
    handleMultiSelect: vi.fn(),
    clearSelection: vi.fn(),
  }),
}));
vi.mock("../../src/ui/hooks/useBulkActions.js", () => ({
  useBulkActions: () => ({
    handleBulkComplete: vi.fn(),
    handleBulkDelete: vi.fn(),
    handleBulkMoveToProject: vi.fn(),
    handleBulkAddTag: vi.fn(),
    bulkMutationPending: appMocks.bulkMutationPending,
    bulkActionRecovery: appMocks.bulkActionRecovery,
    retryBulkAction: appMocks.retryBulkAction,
    isBulkMutationPending: () => appMocks.bulkMutationPending,
  }),
}));
vi.mock("../../src/ui/hooks/useKeyboardNavigation.js", () => ({
  useKeyboardNavigation: (options: {
    enabled: boolean;
    onSelect: (id: string) => void;
    onOpen: (id: string) => void;
  }) => {
    appMocks.keyboardOptions = options;
  },
}));
vi.mock("../../src/ui/hooks/useAppShortcuts.js", () => ({
  useAppShortcuts: (...args: unknown[]) => {
    appMocks.shortcutArgs = args;
  },
}));
vi.mock("../../src/ui/hooks/useReminders.js", () => ({
  useReminders: (options: { onToast: (task: { id: string; title: string }) => void }) => {
    appMocks.reminderOptions = options;
  },
}));
vi.mock("../../src/ui/hooks/useAppCommands.js", () => ({ useAppCommands: () => [] }));

vi.mock("../../src/ui/api/tasks.js", () => ({
  getTaskRelations: vi.fn().mockResolvedValue({ blocks: [], blockedBy: [] }),
  addTaskRelation: vi.fn().mockResolvedValue(undefined),
  removeTaskRelation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../src/ui/app/AppLayout.js", async () => {
  const { TaskDetailPanel } = await import("../../src/ui/components/TaskDetailPanel.js");
  return {
    AppLayout: (props: any) =>
      props.selectedTask ? (
        <TaskDetailPanel
          task={props.selectedTask}
          allTasks={props.tasks}
          onUpdate={props.handleUpdateTask}
          onDelete={props.handleDeleteTask}
          onClose={props.handleCloseDetail}
          onSelect={props.handleSelectTask}
          onNavigatePrev={undefined}
          onNavigateNext={() => props.handleSelectTask(nextTask.id)}
          registerNavigationBlocker={props.registerNavigationBlocker}
          hasNext
        />
      ) : null,
  };
});

import { App } from "../../src/ui/App.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("App task-detail keyboard ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appMocks.keyboardOptions = null;
    appMocks.shortcutArgs = [];
    appMocks.reminderOptions = null;
    appMocks.showToast.mockReset();
    appMocks.navigationBlockers.clear();
    appMocks.admittedNavigation.mockReset();
    appMocks.bulkMutationPending = false;
    appMocks.bulkActionRecovery = null;
    appMocks.retryBulkAction.mockReset().mockResolvedValue({
      state: "durably-acknowledged",
      operation: "tasks.bulkUpdate",
      committed: true,
      durablyAcknowledged: true,
      value: [],
    });
    appMocks.onboardingMarkerLoadState = { status: "ready", error: null };
    appMocks.onboardingMarkerRetryPending = false;
    appMocks.retryOnboardingMarker.mockReset().mockResolvedValue(true);
  });

  it("keeps an App recovery retry in the active trap until delayed success repairs focus", async () => {
    const retry = deferred<boolean>();
    appMocks.onboardingMarkerLoadState = { status: "error", error: "setup unavailable" };
    appMocks.retryOnboardingMarker.mockReturnValue(retry.promise);

    const { rerender } = render(<App />);
    const dialog = await screen.findByRole("dialog", { name: "Task details" });
    const retryButton = screen.getByRole("button", { name: "Retry setup status" });
    retryButton.focus();
    fireEvent.click(retryButton);

    appMocks.onboardingMarkerRetryPending = true;
    rerender(<App />);
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(retryButton).toBeDisabled();
    expect(retryButton).toHaveFocus();

    appMocks.onboardingMarkerLoadState = { status: "ready", error: null };
    appMocks.onboardingMarkerRetryPending = false;
    await act(async () => {
      retry.resolve(true);
      rerender(<App />);
    });

    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    expect(document.body).not.toHaveFocus();
  });

  it("keeps global list/shortcut handlers disabled and exposes a deferred save failure in the modal", async () => {
    const save = deferred<{
      state: "failed";
      operation: "tasks.update";
      committed: false;
      message: string;
      retryable: true;
    }>();
    appMocks.handleUpdateTask.mockReturnValue(save.promise);

    render(<App />);
    const title = await screen.findByLabelText("Task title");
    expect(appMocks.keyboardOptions?.enabled).toBe(false);
    expect(appMocks.shortcutArgs.at(-1)).toBe(false);

    fireEvent.change(title, { target: { value: "Pending app edit" } });
    fireEvent.blur(title);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "j" });
    fireEvent.keyDown(document, { key: "k" });

    act(() => appMocks.reminderOptions?.onToast(nextTask));
    const reminderAction = appMocks.showToast.mock.calls.at(-1)?.[1]?.onClick as () => void;
    act(() => reminderAction());
    act(() => {
      window.dispatchEvent(
        new CustomEvent("junban:open-task-detail", { detail: { taskId: nextTask.id } }),
      );
      appMocks.keyboardOptions?.onSelect(nextTask.id);
      appMocks.keyboardOptions?.onOpen(nextTask.id);
    });

    expect(appMocks.handleCloseDetail).not.toHaveBeenCalled();
    expect(appMocks.handleSelectTask).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Task details" })).toHaveAttribute(
      "aria-busy",
      "true",
    );

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.update",
        committed: false,
        message: "Deferred app failure",
        retryable: true,
      }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Deferred app failure");
    expect(title).toHaveValue("Pending app edit");
    await waitFor(() => expect(title).toHaveFocus());
    expect(appMocks.handleCloseDetail).not.toHaveBeenCalled();

    act(() => reminderAction());
    expect(appMocks.handleSelectTask).toHaveBeenCalledOnce();
    expect(appMocks.handleSelectTask).toHaveBeenCalledWith(nextTask.id);
  });

  it("admits event and global keyboard selection only after a delayed save succeeds", async () => {
    const save = deferred<{
      state: "durably-acknowledged";
      operation: "tasks.update";
      committed: true;
      durablyAcknowledged: true;
      value: Task;
    }>();
    appMocks.handleUpdateTask.mockReturnValue(save.promise);
    render(<App />);

    const title = await screen.findByLabelText("Task title");
    fireEvent.change(title, { target: { value: "Saved app edit" } });
    fireEvent.blur(title);
    act(() => {
      window.dispatchEvent(
        new CustomEvent("junban:open-task-detail", { detail: { taskId: nextTask.id } }),
      );
      appMocks.keyboardOptions?.onSelect(nextTask.id);
    });
    expect(appMocks.handleSelectTask).not.toHaveBeenCalled();

    await act(async () =>
      save.resolve({
        state: "durably-acknowledged",
        operation: "tasks.update",
        committed: true,
        durablyAcknowledged: true,
        value: { ...task, title: "Saved app edit" },
      }),
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent("junban:open-task-detail", { detail: { taskId: nextTask.id } }),
      );
    });
    expect(appMocks.handleSelectTask).toHaveBeenCalledOnce();
    expect(appMocks.handleSelectTask).toHaveBeenCalledWith(nextTask.id);
  });

  it("keeps bulk navigation, task selection, and unload blocked and surfaces remounted recovery", async () => {
    appMocks.bulkMutationPending = true;
    const view = render(<App />);
    await screen.findByRole("dialog", { name: "Task details" });

    const requestNavigation = appMocks.shortcutArgs[6] as (view: string) => void;
    act(() => {
      requestNavigation("today");
      window.dispatchEvent(
        new CustomEvent("junban:open-task-detail", { detail: { taskId: nextTask.id } }),
      );
    });
    const pendingUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(pendingUnload);

    expect(appMocks.admittedNavigation).not.toHaveBeenCalled();
    expect(appMocks.handleSelectTask).not.toHaveBeenCalled();
    expect(pendingUnload.defaultPrevented).toBe(true);

    appMocks.bulkMutationPending = false;
    appMocks.bulkActionRecovery = {
      message: "Late bulk failure remains actionable",
      actionLabel: "Retry complete",
    };
    view.rerender(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent("Late bulk failure remains actionable");
    fireEvent.click(screen.getByRole("button", { name: "Retry complete" }));
    expect(appMocks.retryBulkAction).toHaveBeenCalledOnce();

    act(() => {
      requestNavigation("today");
      window.dispatchEvent(
        new CustomEvent("junban:open-task-detail", { detail: { taskId: nextTask.id } }),
      );
    });
    const settledUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(settledUnload);

    expect(appMocks.admittedNavigation).toHaveBeenCalledWith("today", undefined);
    expect(appMocks.handleSelectTask).toHaveBeenCalledWith(nextTask.id);
    expect(settledUnload.defaultPrevented).toBe(false);
  });
});
