import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const appMocks = vi.hoisted(() => ({
  events: [] as string[],
  dataTabInitialFocuses: [] as string[],
  hydrationStatus: "ready" as "ready" | "error",
  setAppSetting: vi.fn(),
  updateSetting: vi.fn(),
  approvePluginPermissions: vi.fn(),
}));

vi.mock("../../src/ui/app/AppProviders.js", () => ({
  AppProviders: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { confirm_delete: "false", accent_color: "#3b82f6" },
    authoritativeSettings: {},
    hydrationStatus: appMocks.hydrationStatus,
    refreshSettings: vi.fn().mockResolvedValue({}),
    updateSetting: (...args: unknown[]) => appMocks.updateSetting(...args),
  }),
}));

vi.mock("../../src/ui/hooks/useRouting.js", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    useRouting: () => {
      const [settingsTab, setSettingsTab] = React.useState<"general" | "data">("general");
      return {
        currentView: "inbox",
        selectedProjectId: null,
        selectedRouteTaskId: null,
        selectedPluginViewId: null,
        selectedFilterId: null,
        settingsTab,
        focusModeOpen: false,
        setFocusModeOpen: vi.fn(),
        handleNavigate: vi.fn(),
        navigationIsBlocked: () => false,
        registerNavigationBlocker: () => () => undefined,
        openSettingsTab: (tab: "general" | "data") => {
          appMocks.events.push(`settings tab:${tab}`);
          setSettingsTab(tab);
        },
      };
    },
  };
});

vi.mock("../../src/ui/app/useAppState.js", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    useAppState: () => {
      const [settingsOpen, setSettingsOpen] = React.useState(false);
      const [onboardingOpen, setOnboardingOpen] = React.useState(true);
      return {
        featureSettings: { feature_chords: "false" },
        projects: [],
        projectLoadState: { status: "ready", hasData: true, error: null },
        state: { tasks: [], loading: false, hasLoaded: true, loadError: null, refreshError: null },
        refreshTasks: vi.fn(),
        availableTags: [],
        tagLoadState: { status: "ready", hasData: true, error: null },
        savedFilters: [],
        savedFiltersLoadState: { status: "ready", hasData: true, error: null },
        savedFiltersRetryPending: false,
        retrySavedFilters: vi.fn(),
        sections: [],
        sectionLoadState: { status: "ready", hasData: true, error: null, scopeId: null },
        taskComments: [],
        taskActivity: [],
        commentsActivityLoadState: { status: "ready", hasData: true, error: null, scopeId: null },
        blockedTaskIds: new Set(),
        visibleTasks: [],
        inboxTaskCount: 0,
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
        settingsOpen,
        setSettingsOpen,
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
        onboardingOpen,
        setOnboardingOpen,
        onboardingMarkerLoadState: { status: "ready", error: null },
        onboardingMarkerRetryPending: false,
        retryOnboardingMarker: vi.fn(),
        undo: vi.fn(),
        redo: vi.fn(),
        toast: null,
        dismissToast: vi.fn(),
        setToastActionPending: vi.fn(),
        showToast: vi.fn(),
        pluginCommands: [],
        panels: [],
        pluginViews: [],
        executeCommand: vi.fn(),
        builtinPluginIds: new Set(),
        fetchProjects: vi.fn(),
        fetchTags: vi.fn(),
        fetchSections: vi.fn(),
        fetchCommentsAndActivity: vi.fn(),
        setTaskComments: vi.fn(),
        setTaskActivity: vi.fn(),
      };
    },
  };
});

vi.mock("../../src/ui/hooks/useTaskHandlers.js", () => ({
  useTaskHandlers: () => ({
    selectedTaskId: null,
    setSelectedTaskId: vi.fn(),
    selectedTask: null,
    handleCreateTask: vi.fn(),
    handleToggleTask: vi.fn(),
    handleSelectTask: vi.fn(),
    handleCloseDetail: vi.fn(),
    handleUpdateTask: vi.fn(),
    handleDeleteTask: vi.fn(),
    handleUpdateDueDate: vi.fn(),
    handleAddSubtask: vi.fn(),
    handleIndent: vi.fn(),
    handleOutdent: vi.fn(),
    handleReorder: vi.fn(),
  }),
}));
vi.mock("../../src/ui/app/useAppHandlers.js", () => ({
  useAppHandlers: () => ({
    handleDuplicateTask: vi.fn(),
    handleCopyTaskLink: vi.fn(),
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
  }),
}));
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
    selectedIds: new Set(),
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
    bulkMutationPending: false,
    bulkActionRecovery: null,
    retryBulkAction: vi.fn(),
    isBulkMutationPending: () => false,
  }),
}));
vi.mock("../../src/ui/hooks/useKeyboardNavigation.js", () => ({ useKeyboardNavigation: vi.fn() }));
vi.mock("../../src/ui/hooks/useAppShortcuts.js", () => ({ useAppShortcuts: vi.fn() }));
vi.mock("../../src/ui/hooks/useAppCommands.js", () => ({ useAppCommands: () => [] }));
vi.mock("../../src/ui/hooks/useReminders.js", () => ({ useReminders: vi.fn() }));

vi.mock("../../src/ui/app/AppLayout.js", () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="app-background">
      <button type="button">App background</button>
      {children}
    </div>
  ),
}));
vi.mock("../../src/ui/views/settings/DataTab.js", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    DataTab: ({
      initialFocus,
      onInitialFocusApplied,
    }: {
      initialFocus?: "server-connection" | "complete-backup-restore";
      onInitialFocusApplied?: () => void;
    }) => {
      const remoteServerRef = React.useRef<HTMLInputElement>(null);
      const restoreButtonRef = React.useRef<HTMLButtonElement>(null);

      React.useEffect(() => {
        appMocks.dataTabInitialFocuses.push(initialFocus ?? "none");
        if (initialFocus === "server-connection" && remoteServerRef.current) {
          const remoteServer = remoteServerRef.current;
          queueMicrotask(() => {
            remoteServer.focus();
            onInitialFocusApplied?.();
          });
        } else if (initialFocus === "complete-backup-restore" && restoreButtonRef.current) {
          const restoreButton = restoreButtonRef.current;
          queueMicrotask(() => {
            restoreButton.focus();
            onInitialFocusApplied?.();
          });
        }
      }, [initialFocus, onInitialFocusApplied]);

      return (
        <>
          <input ref={remoteServerRef} type="radio" aria-label="Remote server" />
          <label>
            Access token
            <input aria-label="Access token" />
          </label>
          <button ref={restoreButtonRef} type="button">
            Restore complete backup
          </button>
        </>
      );
    },
  };
});
vi.mock("../../src/ui/components/StatusBar.js", () => ({ StatusBar: () => null }));
vi.mock("../../src/ui/hooks/useIsMobile.js", () => ({ useIsMobile: () => false }));
vi.mock("../../src/ui/api/plugins.js", () => ({
  approvePluginPermissions: (...args: unknown[]) => appMocks.approvePluginPermissions(...args),
}));
vi.mock("../../src/ui/api/settings.js", () => ({
  setAppSetting: (...args: unknown[]) => appMocks.setAppSetting(...args),
}));
vi.mock("../../src/ui/themes/manager.js", () => ({ themeManager: { setTheme: vi.fn() } }));
vi.mock("../../src/utils/diagnostics.js", () => ({ recordDiagnostic: vi.fn() }));

import { App } from "../../src/ui/App.js";

function getBackground() {
  return screen.getByTestId("app-background").querySelector("button")!;
}

describe("App onboarding Server Connection recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appMocks.events.length = 0;
    appMocks.dataTabInitialFocuses.length = 0;
    appMocks.hydrationStatus = "ready";
    appMocks.updateSetting.mockImplementation((key: string, value: string) =>
      Promise.resolve({ ok: false, key, value, error: "401 Unauthorized" }),
    );
    appMocks.approvePluginPermissions.mockResolvedValue(undefined);
    appMocks.setAppSetting.mockRejectedValue(new Error("401 Unauthorized"));
  });

  it("hands off from Welcome after settings hydration fails without overlapping inert modals or completing onboarding", async () => {
    appMocks.hydrationStatus = "error";
    const user = userEvent.setup();
    render(<App />);
    const background = getBackground();
    await waitFor(() => expect(background).toHaveProperty("inert", true));

    expect(screen.getByText("Welcome to Junban")).toBeVisible();
    const recoveryAction = screen.getByRole("button", {
      name: "Open Server Connection settings",
    });
    await user.tab();
    expect(recoveryAction).toHaveFocus();
    await user.keyboard("{Enter}");

    const settings = await screen.findByRole("dialog", { name: "Settings" });
    const token = screen.getByRole("textbox", { name: "Access token" });
    const remoteServer = screen.getByRole("radio", { name: "Remote server" });
    await waitFor(() => expect(remoteServer).toHaveFocus());
    expect(appMocks.dataTabInitialFocuses).toContain("server-connection");
    expect(screen.queryByRole("dialog", { name: "Set up Junban" })).toBeNull();
    expect(appMocks.events).toEqual(["settings tab:data"]);
    expect(background).toHaveProperty("inert", true);
    expect(settings).not.toHaveAttribute("inert");
    expect(token).toBeEnabled();
    expect(token.closest("[inert]")).toBeNull();
    expect(appMocks.setAppSetting).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "Set up Junban" })).toBeVisible(),
    );
    expect(screen.getByText("Welcome to Junban")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(background).toHaveProperty("inert", true);
    expect(appMocks.setAppSetting).not.toHaveBeenCalled();
    expect(appMocks.dataTabInitialFocuses).toEqual(["server-connection", "none"]);
  });

  it("hands off after onboarding releases isolation, focuses the one-shot server connection action, and restores uncompleted onboarding", async () => {
    render(<App />);
    const background = getBackground();
    await waitFor(() => expect(background).toHaveProperty("inert", true));

    fireEvent.click(screen.getByRole("button", { name: "Get Started" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Set up later" }));
    fireEvent.click(screen.getByRole("button", { name: "Start using Junban" }));

    const recoveryAction = await screen.findByRole("button", {
      name: "Open Server Connection settings",
    });
    recoveryAction.focus();
    expect(recoveryAction).toHaveFocus();
    fireEvent.click(recoveryAction);

    const settings = await screen.findByRole("dialog", { name: "Settings" });
    const token = screen.getByRole("textbox", { name: "Access token" });
    const remoteServer = screen.getByRole("radio", { name: "Remote server" });
    await waitFor(() => expect(remoteServer).toHaveFocus());
    expect(appMocks.dataTabInitialFocuses).toContain("server-connection");
    expect(screen.queryByRole("dialog", { name: "Set up Junban" })).toBeNull();
    expect(appMocks.events).toEqual(["settings tab:data"]);
    expect(background).toHaveProperty("inert", true);
    expect(settings).not.toHaveAttribute("inert");
    expect(token).toBeEnabled();
    expect(token.closest("[inert]")).toBeNull();
    expect(appMocks.setAppSetting).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "Set up Junban" })).toBeVisible(),
    );
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
    expect(background).toHaveProperty("inert", true);
    expect(appMocks.setAppSetting).not.toHaveBeenCalled();
    expect(appMocks.dataTabInitialFocuses).toEqual(["server-connection", "none"]);
  });
});

describe("App onboarding complete backup restore recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appMocks.events.length = 0;
    appMocks.dataTabInitialFocuses.length = 0;
    appMocks.hydrationStatus = "ready";
    appMocks.updateSetting.mockImplementation((key: string, value: string) =>
      Promise.resolve({ ok: true, key, value }),
    );
    appMocks.approvePluginPermissions.mockResolvedValue(undefined);
    appMocks.setAppSetting.mockResolvedValue(undefined);
  });

  it("hands off from Welcome to Settings > Data and one-shot focuses the restore control without completing onboarding", async () => {
    render(<App />);
    const background = getBackground();
    await waitFor(() => expect(background).toHaveProperty("inert", true));

    expect(screen.getByText("Welcome to Junban")).toBeVisible();
    const restoreAction = screen.getByRole("button", { name: "Restore complete backup" });
    expect(restoreAction).toBeDefined();

    fireEvent.click(restoreAction);

    const settings = await screen.findByRole("dialog", { name: "Settings" });
    const restoreButton = screen.getByRole("button", { name: "Restore complete backup" });
    await waitFor(() => expect(restoreButton).toHaveFocus());
    expect(appMocks.dataTabInitialFocuses).toContain("complete-backup-restore");
    expect(screen.queryByRole("dialog", { name: "Set up Junban" })).toBeNull();
    expect(appMocks.events).toEqual(["settings tab:data"]);
    expect(background).toHaveProperty("inert", true);
    expect(settings).not.toHaveAttribute("inert");
    expect(appMocks.setAppSetting).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "Set up Junban" })).toBeVisible(),
    );
    expect(screen.getByText("Welcome to Junban")).toBeVisible();
    expect(appMocks.setAppSetting).not.toHaveBeenCalled();
    expect(appMocks.dataTabInitialFocuses).toEqual(["complete-backup-restore", "none"]);
  });
});
