import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useCallback } from "react";
import { CalendarCheck, Moon, Sun } from "lucide-react";
import type { NavigateTarget } from "../hooks/useRouting";
import { parseRoute, useRouting } from "../hooks/useRouting";
import { currentTaskRow, TASK_FOCUS_CONTROL } from "./taskRowFocus";
import { AIChatRouteFallback } from "../ai/AIChatRouteFallback";
import { useWorkspace, type WorkspaceContextValue } from "../context/WorkspaceContext";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  useChord,
  ChordIndicator,
  formatShortcutBinding,
  shortcutBindingFor,
  type ShortcutCommand,
} from "../hooks/useChord";
import { useMultiSelect } from "../hooks/useMultiSelect";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { useTaskRecord } from "../hooks/useTaskDetail";
import { useSmartNudges } from "../hooks/useSmartNudges";
import { useReminderDelivery } from "../hooks/useReminderDelivery";
import { Sidebar } from "../components/Sidebar";
import { BottomNavBar } from "../components/BottomNavBar";
import { LiveUpdatesBanner } from "../components/LiveUpdatesBanner";
import { MobileDrawer } from "../components/MobileDrawer";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ToastContainer } from "../components/Toast";
import { BulkActionBar } from "../components/BulkActionBar";
import { ViewSkeleton } from "../components/Skeleton";
import { TaskDetailPanel } from "../components/TaskDetailPanel";
import { Phase2TaskDetailVisualFixture } from "../components/Phase2TaskDetailVisualFixture";
import { CommandPalette, type Command } from "../components/CommandPalette";
import {
  pluginCommandPaletteEntries,
  pluginNavItems,
  PluginCommandDialog,
  PluginStatusBar,
  PluginViewHost,
} from "../plugins/contributions";
import { usePlugins } from "../plugins/PluginProvider";
import type { PluginContribution } from "../plugins/types";
import { SearchModal } from "../components/SearchModal";
import { QuickAddModal } from "../components/QuickAddModal";
import { AddProjectModal } from "../components/AddProjectModal";
import { ExtractTasksModal } from "../components/ExtractTasksModal";
import { TaskMenuContext, TaskMenuOpenerContext, type TaskMenuTarget } from "../hooks/useTaskMenu";
import { OPTIONAL_VIEWS } from "../lib/workspacePresets";
import type { ProjectDto, TaskDto } from "../api/client";
import { DailyPlanningModal } from "../components/DailyPlanningModal";
import { DailyReviewModal } from "../components/DailyReviewModal";
import { WeeklyReviewModal } from "../components/WeeklyReviewModal";
import { FocusMode } from "../components/FocusMode";
import { Today } from "../views/Today";
import { Inbox } from "../views/Inbox";
import { Upcoming } from "../views/Upcoming";
import { Someday } from "../views/Someday";
import { Completed } from "../views/Completed";
import { Cancelled } from "../views/Cancelled";
import { Project } from "../views/Project";
import { TaskPage } from "../views/TaskPage";
import { FiltersLabels } from "../views/FiltersLabels";
import { FilterView } from "../views/FilterView";
import { Calendar } from "../views/Calendar";
import { Matrix } from "../views/Matrix";
import { Stats } from "../views/Stats";
import { DopamineMenu } from "../views/DopamineMenu";
import { Timeblocking } from "../views/Timeblocking";
import { SettingsDialog } from "../views/settings/SettingsDialog";
import { getTask, hasStoredToken } from "../api/client";
import { isShellBlocking, isTaskDetailLayerActive, isolateShellSiblings } from "./shellIsolation";
import { shouldEnableAppShortcuts } from "./shortcutGate";
import { isVisualFixture } from "../lib/visualFixture";
import { VIEW_HEADING_ID, pageTitle } from "../lib/pageTitle";
import { shouldApplyStartupDefaultView, startScreenFromDefaultView } from "../lib/startupView";
import { desktop, isDesktop } from "../desktop/bridge";
import { dismissStartupPlaceholder } from "../desktop/startupPlaceholder";
import { DesktopPluginWarning } from "../desktop/DesktopStatus";
import { DesktopRestart } from "../desktop/DesktopRestart";
import { shouldPlaySoundEvent, soundEventForTaskEvent } from "../lib/soundPolicy";
import { playSound } from "../lib/sounds";
import { aiChatFocusedTaskUrl } from "../ai/focused-task";
import { appHref, appPathname } from "../lib/routeLocation";

const MOBILE_DRAWER_ID = "junban-mobile-nav-drawer";

/** Lazy AI shell only — no provider/voice/network runtime in the startup graph. */
const AIChatRoute = lazy(() =>
  import("../ai/AIChatRoute").then((module) => ({ default: module.AIChatRoute })),
);

const TaskContextMenu = lazy(() =>
  import("../components/TaskContextMenu").then((m) => ({ default: m.TaskContextMenu })),
);

function TaskMenuNotice({ children, onClose }: { children: string; onClose: () => void }) {
  return (
    <dialog
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      aria-label="Task actions"
      onCancel={onClose}
      className="m-auto rounded-lg border border-border bg-surface p-4 text-sm text-on-surface"
    >
      <p role="status">{children}</p>
      <button
        type="button"
        onClick={onClose}
        className="mt-2 rounded px-2 py-1 underline focus-visible:outline-focus"
      >
        Close
      </button>
    </dialog>
  );
}

export function AppLayout() {
  const workspace = useWorkspace();
  const [opened, setOpened] = useState(false);
  const failed = Boolean(workspace.settingsError);
  // The placeholder would hide the error and its Retry button.
  useEffect(() => {
    if (failed) dismissStartupPlaceholder();
  }, [failed]);
  if (!opened) {
    const { catalog, catalogError, settings, settingsError, refreshSettings } = workspace;
    if (!settings || (!catalog && !catalogError)) {
      return (
        <main className="space-y-3 p-6 text-sm text-on-surface">
          <p role={settingsError ? "alert" : "status"}>{settingsError ?? "Loading workspace…"}</p>
          {settingsError && (
            <button
              type="button"
              className="rounded-lg border border-border px-3 py-2 focus-visible:outline-2 focus-visible:outline-focus"
              onClick={() => void refreshSettings()}
            >
              Retry
            </button>
          )}
        </main>
      );
    }
    // Later catalog resyncs must not unmount an open workspace or its drafts.
    setOpened(true);
  }
  return <WorkspaceLayout workspace={workspace} />;
}

function WorkspaceLayout({ workspace }: { workspace: WorkspaceContextValue }) {
  const native = isDesktop();
  // Before paint, so the placeholder gives way to the workspace in a single frame.
  useLayoutEffect(dismissStartupPlaceholder, []);
  // Route-backed overlays replace the pathname and query. Pin explicit fixture
  // identity for this app mount so a visual scene cannot start background work
  // after opening Settings.
  const [visualFixtureSearch] = useState(() => (__JUNBAN_QA__ ? window.location.search : ""));
  const phase2VisualFixture = __JUNBAN_QA__ && isVisualFixture(visualFixtureSearch, "phase-2");
  const phase3VisualFixture = __JUNBAN_QA__ && isVisualFixture(visualFixtureSearch, "phase-3");
  const phase4VisualFixture = __JUNBAN_QA__ && isVisualFixture(visualFixtureSearch, "phase-4");
  const visualFixtureParams = __JUNBAN_QA__ ? new URLSearchParams(visualFixtureSearch) : null;
  const anyVisualFixture = __JUNBAN_QA__ && visualFixtureParams?.has("visual-fixture") === true;
  const phase2TaskDetailVisualFixture =
    __JUNBAN_QA__ &&
    phase2VisualFixture &&
    visualFixtureParams?.get("phase2-detail-fixture") === "1";
  const phase2DetailVisualFixture =
    __JUNBAN_QA__ &&
    phase2VisualFixture &&
    (phase2TaskDetailVisualFixture ||
      visualFixtureParams?.get("phase2-legacy-today-fixture") === "1");
  const {
    route,
    view,
    navigate,
    closeTask,
    settings: settingsLocation,
    settingsOpen,
    closeSettings,
    navigateSettings,
    focusModeOpen,
    setFocusModeOpen,
  } = useRouting();
  const {
    catalog,
    catalogLoading,
    catalogError,
    refreshCatalog,
    toasts,
    showToast,
    dismissToast,
    undo,
    redo,
    liveUpdates,
    retrySync,
    registerTaskEventHandler,
    settings,
    saveSettings,
    restartRequired,
    restartReason,
  } = workspace;
  const {
    contributions: pluginContributions,
    loading: pluginContributionsLoading,
    error: pluginContributionsError,
    refreshContributions,
    handlePluginEvent,
  } = usePlugins();
  const features = settings?.features;
  // The pinned focus scene predates saved feature visibility.
  const focusModeEnabled = phase3VisualFixture || (features?.focus_mode_enabled ?? false);
  const focusModeActive = focusModeOpen && focusModeEnabled;
  const dailyPlanningEnabled = features?.daily_planning_enabled ?? true;
  const weeklyReviewEnabled = features?.weekly_review_enabled ?? true;
  const notifications = settings?.notifications;
  const notificationChannels = notifications?.channels;
  const volumePercent = notifications?.volume_percent ?? 70;
  // Reminder presentation: master + reminder flag; channel gate stays in the delivery hook.
  const reminderSoundEnabled =
    (notifications?.sound_enabled ?? false) && (notifications?.reminder_sound ?? true);
  const { completeTask, uncompleteTask, bulkTasks } = useTaskMutations();
  useSmartNudges({ enabled: !phase2VisualFixture && !phase4VisualFixture && !focusModeActive });
  const startupAppliedRef = useRef(false);

  // First authoritative settings load only: bare `/` uses task_defaults.default_view.
  // Visual fixtures and later navigations (including explicit Today) are left alone.
  useEffect(() => {
    if (!settings) return;
    if (
      !shouldApplyStartupDefaultView({
        pathname: appPathname(),
        alreadyApplied: startupAppliedRef.current,
        visualFixture: anyVisualFixture,
      })
    ) {
      return;
    }
    startupAppliedRef.current = true;
    const start = startScreenFromDefaultView(settings.task_defaults.default_view);
    if (!start || start === "today") return;
    navigate(start);
  }, [settings, anyVisualFixture, navigate]);

  const rootRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isMobile = useIsMobile();
  const settingsWithToasts = isMobile && settingsOpen && toasts.length > 0;
  useEffect(() => {
    if (!settingsWithToasts || !window.matchMedia("(max-height: 30rem)").matches) return;
    // The toast can mount a frame before its reserved space shrinks the Settings pane.
    const focused = document.activeElement;
    const pane = focused?.closest<HTMLElement>(".settings-scrollport");
    if (!pane || !focused?.matches(":focus-visible")) return;
    const observer = new ResizeObserver(() => {
      if (document.activeElement !== focused) return;
      const clipped = focused.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom;
      if (clipped > 0) pane.scrollTop += clipped + 2; // Include the focus ring.
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [settingsWithToasts]);
  const [detailSelection, setDetailSelection] = useState<{
    id: string;
    origin?: HTMLElement[];
    initialFocus?: "subtask";
  } | null>(null);
  const selectedTaskId = detailSelection?.id ?? null;
  const [captureFocus, setCaptureFocus] = useState<{ route: typeof route; request: number } | null>(
    null,
  );
  const addTaskTrigger = captureFocus?.route === route ? captureFocus.request : 0;
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pluginCommand, setPluginCommand] = useState<PluginContribution | null>(null);
  const [projectEditor, setProjectEditor] = useState<ProjectDto | "new" | null>(null);
  const projectModalOpen = projectEditor !== null;
  const openProject = (project?: ProjectDto) => {
    setDrawerOpen(false);
    setProjectEditor(project ?? "new");
  };
  const [extractOpen, setExtractOpen] = useState(false);
  const [taskMenu, setTaskMenu] = useState<TaskMenuTarget | null>(null);
  const [planMyDayOpen, setPlanMyDayOpen] = useState(false);
  const [endOfDayOpen, setEndOfDayOpen] = useState(false);
  const [weeklyReviewOpen, setWeeklyReviewOpen] = useState(false);
  const {
    task: detailTask,
    authorityEpoch: detailEpoch,
    loading: detailLoading,
    error: detailError,
    retry: retryDetail,
  } = useTaskRecord(selectedTaskId);
  const [focusStartTaskId, setFocusStartTaskId] = useState<string | null>(null);
  const focusMutationPendingRef = useRef(false);
  const multiSelect = useMultiSelect();
  const selectedTaskIdRef = useRef<string | null>(null);
  const taskDetailOpenerRef = useRef<HTMLElement | null>(null);
  const searchOpenerRef = useRef<HTMLElement | null>(null);
  const settingsOpenerRef = useRef<HTMLElement | null>(null);
  const settingsWasOpenRef = useRef(settingsOpen);
  selectedTaskIdRef.current = selectedTaskId;

  useEffect(() => {
    const wasOpen = settingsWasOpenRef.current;
    settingsWasOpenRef.current = settingsOpen;
    if (!wasOpen || settingsOpen) return;
    const target = settingsOpenerRef.current;
    queueMicrotask(() => {
      if (!target?.isConnected) return;
      target.focus({ preventScroll: true });
      settingsOpenerRef.current = null;
    });
  }, [settingsOpen]);

  // Isolate only while a real detail overlay/loading cover is up — a bare
  // selectedTaskId after a rejected getTask must not leave the shell locked.
  const taskDetailActive =
    isTaskDetailLayerActive(selectedTaskId, detailTask, detailLoading) ||
    Boolean(selectedTaskId && detailError);
  const blockingLayerOpen = isShellBlocking({
    drawerOpen,
    quickAddOpen,
    searchOpen,
    paletteOpen: paletteOpen || extractOpen || pluginCommand !== null,
    projectModalOpen,
    taskDetailActive,
    planMyDayOpen,
    endOfDayOpen,
    weeklyReviewOpen,
    focusModeOpen,
    settingsOpen,
  });

  useReminderDelivery({
    enabled:
      !anyVisualFixture &&
      !restartRequired &&
      hasStoredToken() &&
      !catalogLoading &&
      !!settings &&
      (!native || !!notificationChannels?.some((channel) => channel !== "native")),
    foregroundOnly: native,
    onInApp: (reminder) => {
      showToast("info", reminder.title, {
        inverted: true,
        durationMs: 8000,
        href: appHref(`/tasks/${reminder.taskId}`),
        hrefLabel: "Open",
      });
    },
    playSound: (signal) => playSound("reminder", volumePercent, signal),
    soundEnabled: reminderSoundEnabled,
    allowedChannels: notificationChannels,
  });

  useEffect(() => {
    if (
      native &&
      catalog &&
      !catalogLoading &&
      settings &&
      performance.getEntriesByName("junban:authenticated-workspace").length === 0
    ) {
      performance.mark("junban:authenticated-workspace");
    }
  }, [native, catalog, catalogLoading, settings]);

  // Task event sounds use the same committed-event fan-out as detail refresh.
  // Visual fixtures never emit audio.
  useEffect(() => {
    if (anyVisualFixture || !notifications) return;
    return registerTaskEventHandler((event, provisional) => {
      if (provisional) return;
      const soundEvent = soundEventForTaskEvent(event.event_type);
      if (!soundEvent) return;
      if (
        !shouldPlaySoundEvent(
          {
            sound_enabled: notifications.sound_enabled,
            volume_percent: notifications.volume_percent,
            task_completed_sound: notifications.task_completed_sound,
            task_created_sound: notifications.task_created_sound,
            task_deleted_sound: notifications.task_deleted_sound,
            reminder_sound: notifications.reminder_sound,
            channels: notifications.channels,
          },
          soundEvent,
        )
      ) {
        return;
      }
      void playSound(soundEvent, notifications.volume_percent);
    });
  }, [anyVisualFixture, notifications, registerTaskEventHandler]);

  // Plugin product events drop contribution authority and refresh.
  useEffect(() => {
    if (anyVisualFixture) return;
    return registerTaskEventHandler((event) => {
      if (typeof event.event_type === "string" && event.event_type.startsWith("plugin.")) {
        handlePluginEvent(event.event_type);
      }
    });
  }, [anyVisualFixture, registerTaskEventHandler, handlePluginEvent]);

  // Keep every background sibling out of the accessibility and focus trees while
  // a drawer, panel, loading cover, or modal owns interaction. Overlay hosts
  // (detail, modals, toasts) opt out via data-app-overlay.
  useEffect(() => {
    if (!blockingLayerOpen) return;
    const root = rootRef.current;
    if (!root) return;

    let restore: (() => void) | undefined;
    let cancelled = false;
    // Focus traps capture their opener in sibling effects. Isolate in the next
    // microtask so the opener is remembered before `inert` can move focus.
    queueMicrotask(() => {
      if (cancelled) return;
      restore = isolateShellSiblings(root);
    });

    return () => {
      cancelled = true;
      restore?.();
    };
  }, [blockingLayerOpen]);

  const focusState = useRef({ route, startup: true });
  const clearSelection = multiSelect.clear;
  useEffect(() => {
    const state = focusState.current;
    const untouched = document.activeElement === document.body;
    if (state.route !== route) {
      focusState.current = { route, startup: false };
      clearSelection();
      if (native && untouched) return;
    } else {
      if (!state.startup) return;
      state.startup = false;
      // Don't steal early input or skip the desktop window controls.
      if (native || !untouched) return;
    }
    mainRef.current?.focus({ preventScroll: true });
  }, [route, native, clearSelection]);

  const projectName =
    route.name === "project" ? catalog?.projects.find((p) => p.id === route.projectId)?.name : null;
  const filterName =
    route.name === "saved-filter"
      ? catalog?.saved_filters.find((f) => f.id === route.filterId)?.name
      : null;
  const pluginViewTitle =
    route.name === "plugin-view"
      ? pluginContributions.find(
          (entry) =>
            entry.kind === "view" &&
            entry.pluginId === route.pluginId &&
            entry.localId === route.surfaceId,
        )?.title
      : null;
  useEffect(() => {
    document.title = pageTitle(route, { projectName, filterName, pluginViewTitle, settingsOpen });
  }, [route, projectName, filterName, pluginViewTitle, settingsOpen]);

  const handleNavigate = useCallback(
    (target: NavigateTarget) => {
      if (typeof target === "object" && target.name === "settings") {
        settingsOpenerRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      navigate(target);
      setDrawerOpen(false);
    },
    [navigate],
  );

  const followToastHref = useCallback(
    (href: string) => {
      // Product links are canonical paths on web and root-document fragments in the desktop app.
      const target = parseRoute(href.startsWith("/#/") ? href.slice(2) : href);
      if (target) handleNavigate(target);
    },
    [handleNavigate],
  );

  const handleAskAi = useCallback(
    (taskId: string) => {
      setDetailSelection(null);
      handleNavigate("ai-chat");
      window.history.replaceState(null, "", appHref(aiChatFocusedTaskUrl(taskId)));
    },
    [handleNavigate],
  );

  const handleAddTask = useCallback(() => {
    if (mainRef.current?.querySelector('input[name="task"]:enabled:not([readonly])')) {
      setCaptureFocus((previous) => ({ route, request: (previous?.request ?? 0) + 1 }));
    } else {
      setQuickAddOpen(true);
    }
  }, [route]);

  const handleSelectTask = useCallback(
    (id: string, opener?: HTMLElement, initialFocus?: "subtask") => {
      const focused = opener ?? document.activeElement;
      taskDetailOpenerRef.current =
        focused instanceof HTMLElement && focused !== document.body ? focused : null;
      const main = mainRef.current;
      const row = focused?.closest("[data-density-row], [data-task-focus-control]");
      setDetailSelection({
        id,
        initialFocus,
        origin:
          main && row && main.contains(row)
            ? [...main.querySelectorAll<HTMLElement>("[data-task-focus-control]")]
            : undefined,
      });
    },
    [],
  );
  const originRows = detailSelection?.origin;
  const originIndex = originRows?.findIndex((row) => row.dataset.taskId === selectedTaskId) ?? -1;
  const adjacent = (step: number) => {
    if (!originRows || originIndex < 0) return;
    for (let i = originIndex + step; i >= 0 && i < originRows.length; i += step) {
      const row = originRows[i];
      const id = row.dataset.taskId;
      if (!row.isConnected || !id) continue;
      return () => {
        taskDetailOpenerRef.current = row;
        setDetailSelection({ id, origin: originRows });
      };
    }
  };

  const openSearch = useCallback(() => {
    const focused = document.activeElement;
    searchOpenerRef.current =
      focused instanceof HTMLElement && focused !== document.body ? focused : null;
    setSearchOpen(true);
  }, []);

  const handleSearchResult = useCallback((id: string) => {
    taskDetailOpenerRef.current = searchOpenerRef.current;
    setDetailSelection({ id });
  }, []);

  const handleEnterFocusMode = useCallback(
    (taskId?: string) => {
      if (!focusModeEnabled) return;
      setFocusStartTaskId(taskId ?? selectedTaskIdRef.current);
      setDetailSelection(null);
      setFocusModeOpen(true);
    },
    [focusModeEnabled, setFocusModeOpen],
  );

  const handleCloseFocusMode = useCallback(() => {
    if (focusMutationPendingRef.current) return;
    setFocusModeOpen(false);
    setFocusStartTaskId(null);
  }, [setFocusModeOpen]);

  const handleOpenFullPage = useCallback(
    (taskId: string) => {
      setDetailSelection(null);
      navigate({ name: "task", taskId });
    },
    [navigate],
  );

  // Toggle task (complete/uncomplete based on current status)
  const handleToggleTask = useCallback(
    async (id: string, knownStatus?: TaskDto["status"]): Promise<boolean> => {
      try {
        const status = knownStatus ?? (await getTask(id)).status;
        const result = status === "completed" ? await uncompleteTask(id) : await completeTask(id);
        return result !== null;
      } catch {
        return false;
      }
    },
    [completeTask, uncompleteTask],
  );

  // Bulk actions
  const handleBulkComplete = useCallback(async () => {
    const ids = [...multiSelect.selectedIds];
    const result = await bulkTasks({ action: { type: "complete" }, task_ids: ids });
    if (result) multiSelect.clear();
    return result !== null;
  }, [multiSelect, bulkTasks]);

  const handleBulkDelete = useCallback(async () => {
    const ids = [...multiSelect.selectedIds];
    const result = await bulkTasks({ action: { type: "delete" }, task_ids: ids });
    if (result) multiSelect.clear();
    return result !== null;
  }, [multiSelect, bulkTasks]);

  const handleBulkMove = useCallback(
    async (projectId: string | null) => {
      const ids = [...multiSelect.selectedIds];
      const result = await bulkTasks({
        action: { type: "move", target: { project_id: projectId, order: "keep" } },
        task_ids: ids,
      });
      if (result) multiSelect.clear();
      return result !== null;
    },
    [multiSelect, bulkTasks],
  );

  const handleBulkTag = useCallback(
    async (tagId: string) => {
      const ids = [...multiSelect.selectedIds];
      const result = await bulkTasks({
        action: { type: "tag", change: { add: [tagId] } },
        task_ids: ids,
      });
      if (result) multiSelect.clear();
      return result !== null;
    },
    [multiSelect, bulkTasks],
  );

  // Settings are applied here only after WorkspaceContext receives an
  // authoritative server snapshot (initial load, save refresh, or SSE resync).
  const shortcut = (action: string, fallback: string) => {
    const binding = shortcutBindingFor(settings?.keyboard_shortcuts, action, fallback);
    return binding.includes(" ") && !settings?.workflow?.chords_enabled ? "" : binding;
  };
  const commandVisible = (id: string) =>
    (id !== "filters" || settings?.workflow?.filters_enabled !== false) &&
    (!OPTIONAL_VIEWS.some((view) => view.id === id) ||
      !settings?.visible_views ||
      settings.visible_views.includes(id));
  const focusListRow = (step: number) => {
    const main = mainRef.current;
    if (
      !main ||
      (document.activeElement !== document.body && !main.contains(document.activeElement))
    )
      return false;
    const rows = main.querySelectorAll<HTMLElement>(TASK_FOCUS_CONTROL);
    if (!rows.length) return false;
    const index = Array.prototype.indexOf.call(rows, currentTaskRow(main, document.activeElement));
    const next = index < 0 ? (step > 0 ? 0 : rows.length - 1) : index + step;
    rows[next]?.focus();
    return true;
  };

  // Keyboard shortcuts
  const commands: ShortcutCommand[] = [
    {
      id: "quick-add",
      description: "Quick Add",
      binding: shortcut("quick-add", "cmd+a"),
      action: () => setQuickAddOpen(true),
    },
    {
      id: "search",
      description: "Search",
      binding: shortcut("search", "cmd+k"),
      action: openSearch,
    },
    {
      id: "command-palette",
      description: "Command Palette",
      binding: shortcut("command-palette", "cmd+shift+p"),
      action: () => setPaletteOpen(true),
    },
    {
      id: "new-project",
      description: "New Project",
      binding: shortcut("new-project", "g n"),
      action: () => openProject(),
    },
    {
      id: "undo",
      description: "Undo",
      binding: shortcut("undo", "cmd+z"),
      action: () => void undo(),
    },
    {
      id: "redo",
      description: "Redo",
      binding: shortcut("redo", "cmd+shift+z"),
      action: () => void redo(),
    },
    {
      id: "today",
      description: "Go to Today",
      binding: shortcut("today", "g t"),
      action: () => handleNavigate("today"),
    },
    {
      id: "inbox",
      description: "Go to Inbox",
      binding: shortcut("inbox", "g i"),
      action: () => handleNavigate("inbox"),
    },
    {
      id: "upcoming",
      description: "Go to Upcoming",
      binding: shortcut("upcoming", "g u"),
      action: () => handleNavigate("upcoming"),
    },
    {
      id: "someday",
      description: "Go to Someday",
      binding: shortcut("someday", "g s"),
      action: () => handleNavigate("someday"),
    },
    {
      id: "completed",
      description: "Go to Completed",
      binding: shortcut("completed", "g c"),
      action: () => handleNavigate("completed"),
    },
    {
      id: "cancelled",
      description: "Go to Cancelled",
      binding: shortcut("cancelled", "g x"),
      action: () => handleNavigate("cancelled"),
    },
    {
      id: "filters",
      description: "Go to Filters & Labels",
      binding: shortcut("filters", "g f"),
      action: () => handleNavigate("filters-labels"),
    },
    ...(!phase2VisualFixture
      ? [
          ...(focusModeEnabled
            ? [
                {
                  id: "focus-mode",
                  description: "Enter Focus Mode",
                  binding: shortcut("focus-mode", "cmd+shift+f"),
                  action: () => handleEnterFocusMode(),
                },
              ]
            : []),
          ...(dailyPlanningEnabled
            ? [
                {
                  id: "plan-my-day",
                  description: "Plan My Day",
                  binding: shortcut("plan-my-day", "g p"),
                  action: () => setPlanMyDayOpen(true),
                },
                {
                  id: "end-of-day",
                  description: "End of Day",
                  binding: shortcut("end-of-day", "g e"),
                  action: () => setEndOfDayOpen(true),
                },
              ]
            : []),
          ...(weeklyReviewEnabled
            ? [
                {
                  id: "weekly-review",
                  description: "Weekly Review",
                  binding: shortcut("weekly-review", "g w"),
                  action: () => setWeeklyReviewOpen(true),
                },
              ]
            : []),
        ]
      : []),
    {
      id: "toggle-theme",
      description: "Toggle light and dark theme",
      binding: shortcut("toggle-theme", "cmd+shift+d"),
      action: () => {
        if (!settings) return;
        const light = !document.documentElement.matches(".dark, .nord");
        void saveSettings({
          appearance: { ...settings.appearance, theme: light ? "dark" : "light" },
        }).catch(() => showToast("error", "Could not change theme."));
      },
    },
    {
      id: "next-task",
      description: "Focus next task",
      binding: shortcut("next-task", "j"),
      action: () => focusListRow(1),
    },
    {
      id: "previous-task",
      description: "Focus previous task",
      binding: shortcut("previous-task", "k"),
      action: () => focusListRow(-1),
    },
  ];

  const { chord } = useChord(
    commands.filter((command) => command.binding && commandVisible(command.id)),
    shouldEnableAppShortcuts({
      quickAddOpen,
      searchOpen,
      paletteOpen: paletteOpen || extractOpen || taskMenu !== null || pluginCommand !== null,
      selectedTaskId,
      projectModalOpen,
      drawerOpen,
      planMyDayOpen,
      endOfDayOpen,
      weeklyReviewOpen,
      focusModeOpen,
      settingsOpen,
    }),
  );

  const reviewActions = [
    ...(dailyPlanningEnabled
      ? [
          {
            id: "plan-my-day",
            label: "Plan My Day",
            icon: Sun,
            onClick: () => {
              setDrawerOpen(false);
              setPlanMyDayOpen(true);
            },
          },
          {
            id: "end-of-day",
            label: "End of Day",
            icon: Moon,
            onClick: () => {
              setDrawerOpen(false);
              setEndOfDayOpen(true);
            },
          },
        ]
      : []),
    ...(weeklyReviewEnabled
      ? [
          {
            id: "weekly-review",
            label: "Weekly Review",
            icon: CalendarCheck,
            onClick: () => {
              setDrawerOpen(false);
              setWeeklyReviewOpen(true);
            },
          },
        ]
      : []),
  ];

  // Command palette commands
  const paletteCommands: Command[] = [
    {
      id: "quick-add",
      name: "Quick Add Task",
      callback: () => setQuickAddOpen(true),
      hotkey: formatShortcutBinding(shortcut("quick-add", "cmd+a")),
    },
    ...(native
      ? [
          {
            id: "quick-capture",
            name: "Open Quick Capture",
            callback: () => {
              void desktop.openCapture().catch((error: unknown) => {
                showToast(
                  "error",
                  error instanceof Error ? error.message : "Could not open Quick Capture.",
                );
              });
            },
          },
        ]
      : []),
    {
      id: "search",
      name: "Search Tasks",
      callback: openSearch,
      hotkey: formatShortcutBinding(shortcut("search", "cmd+k")),
    },
    {
      id: "new-project",
      name: "New Project",
      callback: () => openProject(),
      hotkey: formatShortcutBinding(shortcut("new-project", "g n")),
    },
    {
      id: "undo",
      name: "Undo Last Action",
      callback: () => void undo(),
      hotkey: formatShortcutBinding(shortcut("undo", "cmd+z")),
    },
    {
      id: "redo",
      name: "Redo Last Action",
      callback: () => void redo(),
      hotkey: formatShortcutBinding(shortcut("redo", "cmd+shift+z")),
    },
    { id: "today", name: "Go to Today", callback: () => handleNavigate("today") },
    { id: "inbox", name: "Go to Inbox", callback: () => handleNavigate("inbox") },
    { id: "upcoming", name: "Go to Upcoming", callback: () => handleNavigate("upcoming") },
    { id: "someday", name: "Go to Someday", callback: () => handleNavigate("someday") },
    { id: "completed", name: "Go to Completed", callback: () => handleNavigate("completed") },
    { id: "cancelled", name: "Go to Cancelled", callback: () => handleNavigate("cancelled") },
    {
      id: "filters",
      name: "Go to Filters & Labels",
      callback: () => handleNavigate("filters-labels"),
    },
    ...(!phase2VisualFixture
      ? [
          { id: "calendar", name: "Go to Calendar", callback: () => handleNavigate("calendar") },
          { id: "matrix", name: "Go to Matrix", callback: () => handleNavigate("matrix") },
          { id: "stats", name: "Go to Stats", callback: () => handleNavigate("stats") },
          {
            id: "dopamine-menu",
            name: "Go to Quick Wins",
            callback: () => handleNavigate("dopamine-menu"),
          },
          {
            id: "timeblocking",
            name: "Go to Timeblocking",
            callback: () => handleNavigate("timeblocking"),
          },
          {
            id: "settings",
            name: "Go to Settings",
            callback: () => handleNavigate({ name: "settings" }),
          },
          {
            id: "settings-keyboard",
            name: "Keyboard shortcuts",
            callback: () => handleNavigate({ name: "settings", tab: "keyboard" }),
          },
          {
            id: "settings-data",
            name: "Go to Data",
            callback: () => handleNavigate({ name: "settings", tab: "data" }),
          },
          {
            id: "settings-templates",
            name: "Go to Templates",
            callback: () => handleNavigate({ name: "settings", tab: "templates" }),
          },
          ...(focusModeEnabled
            ? [
                {
                  id: "focus-mode",
                  name: "Enter Focus Mode",
                  callback: () => handleEnterFocusMode(),
                  hotkey: formatShortcutBinding(shortcut("focus-mode", "cmd+shift+f")),
                },
              ]
            : []),
          ...reviewActions.map(({ id, label, onClick }) => ({
            id,
            name: label,
            callback: onClick,
          })),
          {
            id: "settings-plugins",
            name: "Go to Extensions",
            callback: () => handleNavigate({ name: "settings", tab: "plugins" }),
          },
          ...pluginCommandPaletteEntries(pluginContributions, setPluginCommand),
          ...pluginNavItems(pluginContributions).map((item) => ({
            id: item.id,
            name: `Go to ${item.label} (plugin)`,
            callback: () =>
              handleNavigate({
                name: "plugin-view",
                pluginId: item.pluginId,
                surfaceId: item.surfaceId,
              }),
          })),
        ]
      : []),
    { id: "extract-tasks", name: "Extract tasks from text", callback: () => setExtractOpen(true) },
  ];

  // Find current project for Project view
  const currentProject =
    route.name === "project"
      ? (catalog?.projects.find((p) => p.id === route.projectId) ?? null)
      : null;

  if (native && restartReason !== null) return <DesktopRestart reason={restartReason} />;

  const shell = (
    <div
      ref={rootRef}
      data-settings-with-toasts={settingsWithToasts || undefined}
      className={`flex flex-col bg-surface pb-[--height-bottom-nav] text-on-surface md:pb-0 ${
        native
          ? "relative h-full"
          : phase2VisualFixture
            ? "h-screen"
            : "h-screen md:h-[calc(100vh-25px)]"
      }`}
    >
      {!native && (
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-accent-action focus:text-on-accent-action focus:rounded-lg focus:text-sm"
        >
          Skip to main content
        </a>
      )}

      <DesktopPluginWarning workspace />

      {!restartRequired && <LiveUpdatesBanner state={liveUpdates} onReconnect={retrySync} />}
      {!catalog && catalogError && (
        <div role="alert" className="border-b border-error/30 bg-error/10 px-4 py-2 text-sm">
          Could not load the workspace catalog. {catalogError}{" "}
          <button
            type="button"
            className="rounded underline focus-visible:outline-2 focus-visible:outline-focus"
            onClick={refreshCatalog}
          >
            Retry
          </button>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Desktop sidebar */}
        <div className="hidden md:flex">
          <ErrorBoundary
            fallback={
              <div className="p-4 text-sm text-on-surface-secondary">Sidebar failed to load.</div>
            }
          >
            <Sidebar
              currentView={view}
              currentRoute={route}
              onNavigate={handleNavigate}
              onAddTask={handleAddTask}
              onSearch={openSearch}
              searchBinding={shortcut("search", "cmd+k")}
              addBinding={shortcut("quick-add", "cmd+a")}
              reviewActions={reviewActions}
              collapsed={sidebarCollapsed}
              onToggleCollapsed={() => setSidebarCollapsed(!sidebarCollapsed)}
              catalog={catalog}
              onOpenProjectModal={openProject}
              phase2VisualFixture={phase2VisualFixture}
              phase3VisualFixture={phase3VisualFixture}
              pluginTools={pluginNavItems(pluginContributions).map((item) => ({
                id: item.id,
                label: item.label,
                pluginId: item.pluginId,
                surfaceId: item.surfaceId,
              }))}
            />
          </ErrorBoundary>
        </div>

        {/* Main content */}
        <main
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          aria-labelledby={VIEW_HEADING_ID}
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              event.target instanceof HTMLElement &&
              event.target.matches("[data-task-focus-control]")
            ) {
              event.currentTarget.focus({ preventScroll: true });
            }
          }}
          className="flex-1 overflow-auto p-3 md:p-6 flex flex-col focus:outline-none"
        >
          <div className="max-w-7xl w-full mx-auto flex-1 flex flex-col">
            <ErrorBoundary
              fallback={
                <div className="p-4 text-sm text-on-surface-secondary">
                  This view failed to load.
                </div>
              }
            >
              <div className="animate-fade-in flex-1 flex flex-col">
                {/* Bulk action bar */}
                {multiSelect.count > 0 && (
                  <BulkActionBar
                    selectedCount={multiSelect.count}
                    onComplete={handleBulkComplete}
                    onDelete={handleBulkDelete}
                    onMoveToProject={handleBulkMove}
                    onAddTag={handleBulkTag}
                    onClear={multiSelect.clear}
                    projects={catalog?.projects ?? []}
                    tags={catalog?.tags ?? []}
                  />
                )}

                {/* View routing */}
                {route.name === "today" && (
                  <Today
                    onOpenAiSettings={() => handleNavigate({ name: "settings", tab: "ai" })}
                    onToggleTask={handleToggleTask}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    selectedTaskIds={multiSelect.selectedIds}
                    onMultiSelect={multiSelect.handleSelect}
                    autoFocusTrigger={addTaskTrigger}
                    onPlanMyDay={
                      phase2VisualFixture || !dailyPlanningEnabled
                        ? undefined
                        : () => setPlanMyDayOpen(true)
                    }
                    onEndOfDay={
                      phase2VisualFixture || !dailyPlanningEnabled
                        ? undefined
                        : () => setEndOfDayOpen(true)
                    }
                    onWeeklyReview={
                      phase2VisualFixture || !weeklyReviewEnabled
                        ? undefined
                        : () => setWeeklyReviewOpen(true)
                    }
                    phase2DetailVisualFixture={phase2DetailVisualFixture}
                  />
                )}
                {route.name === "inbox" && (
                  <Inbox
                    onOpenAiSettings={() => handleNavigate({ name: "settings", tab: "ai" })}
                    onToggleTask={handleToggleTask}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    selectedTaskIds={multiSelect.selectedIds}
                    onMultiSelect={multiSelect.handleSelect}
                    autoFocusTrigger={addTaskTrigger}
                  />
                )}
                {route.name === "upcoming" && (
                  <Upcoming
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    selectedTaskIds={multiSelect.selectedIds}
                    onMultiSelect={multiSelect.handleSelect}
                    autoFocusTrigger={addTaskTrigger}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "someday" && <Someday onSelectTask={handleSelectTask} />}
                {route.name === "completed" && <Completed onSelectTask={handleSelectTask} />}
                {route.name === "cancelled" && <Cancelled onSelectTask={handleSelectTask} />}
                {route.name === "filters-labels" && (
                  <FiltersLabels
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    selectedTaskIds={multiSelect.selectedIds}
                    onMultiSelect={multiSelect.handleSelect}
                    onNavigate={handleNavigate}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "saved-filter" && (
                  <FilterView
                    filterId={route.filterId}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    selectedTaskIds={multiSelect.selectedIds}
                    onMultiSelect={multiSelect.handleSelect}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "project" && currentProject && route.layout === "calendar" && (
                  <Calendar
                    projectId={currentProject.id}
                    project={currentProject}
                    onSelectTask={handleSelectTask}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "project" && currentProject && route.layout !== "calendar" && (
                  <Project
                    project={currentProject}
                    forceBoard={route.layout === "board"}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    selectedTaskIds={multiSelect.selectedIds}
                    onMultiSelect={multiSelect.handleSelect}
                    autoFocusTrigger={addTaskTrigger}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "project" && catalog && !currentProject && !catalogLoading && (
                  <div className="py-12 text-center">
                    <p className="text-sm text-on-surface-muted">Project not found.</p>
                  </div>
                )}
                {route.name === "project" && catalogLoading && <ViewSkeleton />}
                {route.name === "task" && <TaskPage taskId={route.taskId} onClose={closeTask} />}
                {route.name === "search" && (
                  <SearchModal
                    page
                    isOpen
                    onClose={() => navigate("today")}
                    onSelectTask={handleSelectTask}
                  />
                )}
                {route.name === "calendar" && (
                  <Calendar onSelectTask={handleSelectTask} onToggleTask={handleToggleTask} />
                )}
                {route.name === "matrix" && (
                  <Matrix
                    onSelectTask={handleSelectTask}
                    onToggleTask={handleToggleTask}
                    selectedTaskId={selectedTaskId}
                  />
                )}
                {route.name === "stats" && <Stats />}
                {route.name === "dopamine-menu" && (
                  <DopamineMenu
                    onSelectTask={handleSelectTask}
                    onToggleTask={handleToggleTask}
                    selectedTaskId={selectedTaskId}
                    selectedTaskIds={multiSelect.selectedIds}
                    onMultiSelect={multiSelect.handleSelect}
                  />
                )}
                {route.name === "timeblocking" && (
                  <Timeblocking onSelectTask={handleSelectTask} onToggleTask={handleToggleTask} />
                )}
                {route.name === "ai-chat" && (
                  <>
                    <h1 id={VIEW_HEADING_ID} className="sr-only">
                      AI Assistant
                    </h1>
                    <Suspense fallback={<AIChatRouteFallback />}>
                      <AIChatRoute
                        onOpenSettings={() => handleNavigate({ name: "settings", tab: "ai" })}
                        onOpenVoiceSettings={() =>
                          handleNavigate({ name: "settings", tab: "voice" })
                        }
                        onSelectTask={handleSelectTask}
                      />
                    </Suspense>
                  </>
                )}
                {route.name === "plugin-view" &&
                  (() => {
                    const contribution = pluginContributions.find(
                      (entry) =>
                        entry.kind === "view" &&
                        entry.pluginId === route.pluginId &&
                        entry.localId === route.surfaceId,
                    );
                    if (contribution) return <PluginViewHost contribution={contribution} />;
                    return (
                      <section className="mx-auto w-full max-w-lg px-6 py-12">
                        <h1 id={VIEW_HEADING_ID} className="text-lg font-semibold text-on-surface">
                          Plugin view
                        </h1>
                        {pluginContributionsLoading ? (
                          <p role="status">Loading plugin view…</p>
                        ) : pluginContributionsError ? (
                          <>
                            <p role="alert" className="mt-2 text-sm text-error">
                              Could not load plugin views.
                            </p>
                            <button
                              type="button"
                              className="mt-3 underline"
                              onClick={() => void refreshContributions()}
                            >
                              Retry
                            </button>
                          </>
                        ) : (
                          <p className="mt-2 text-sm text-on-surface-secondary">
                            This plugin view is unavailable.
                          </p>
                        )}
                      </section>
                    );
                  })()}
              </div>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {!phase2VisualFixture && !anyVisualFixture ? <PluginStatusBar /> : null}

      {/* Mobile drawer */}
      {isMobile && (
        <div className="contents" data-app-overlay>
          <MobileDrawer
            id={MOBILE_DRAWER_ID}
            open={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            manageBackground={false}
          >
            <Sidebar
              currentView={view}
              currentRoute={route}
              onNavigate={handleNavigate}
              onAddTask={() => {
                setDrawerOpen(false);
                handleAddTask();
              }}
              onSearch={() => {
                setDrawerOpen(false);
                openSearch();
              }}
              collapsed={false}
              mobile
              searchBinding={shortcut("search", "cmd+k")}
              addBinding={shortcut("quick-add", "cmd+a")}
              reviewActions={reviewActions}
              catalog={catalog}
              onOpenProjectModal={openProject}
              phase2VisualFixture={phase2VisualFixture}
              phase3VisualFixture={phase3VisualFixture}
              pluginTools={pluginNavItems(pluginContributions).map((item) => ({
                id: item.id,
                label: item.label,
                pluginId: item.pluginId,
                surfaceId: item.surfaceId,
              }))}
            />
          </MobileDrawer>
        </div>
      )}

      {/* Mobile nav */}
      {isMobile && (
        <BottomNavBar
          currentView={view}
          onNavigate={handleNavigate}
          onAddTask={handleAddTask}
          onMenuOpen={() => setDrawerOpen(true)}
          menuOpen={drawerOpen}
          menuId={MOBILE_DRAWER_ID}
        />
      )}

      {/* Task detail panel — stays mounted across background refreshes so drafts survive. */}
      <div className="contents" data-app-overlay>
        {selectedTaskId &&
          detailTask &&
          detailTask.id === selectedTaskId &&
          (__JUNBAN_QA__ && phase2TaskDetailVisualFixture ? (
            <Phase2TaskDetailVisualFixture
              task={detailTask}
              onClose={() => setDetailSelection(null)}
            />
          ) : (
            <TaskDetailPanel
              key={detailTask.id}
              task={detailTask}
              authorityEpoch={detailEpoch}
              initialFocus={detailSelection?.initialFocus}
              onClose={() => setDetailSelection(null)}
              onPrevious={adjacent(-1)}
              onNext={adjacent(1)}
              onOpenFullPage={handleOpenFullPage}
              returnFocusTo={taskDetailOpenerRef.current}
              returnFocusFallback={mainRef.current}
              onEnterFocusMode={
                focusModeEnabled ? (taskId) => handleEnterFocusMode(taskId) : undefined
              }
              onAskAi={handleAskAi}
              phase3VisualFixture={phase3VisualFixture}
            />
          ))}
        {selectedTaskId && detailLoading && (!detailTask || detailTask.id !== selectedTaskId) && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
            role="status"
            aria-label="Loading task details"
          >
            <p className="rounded-lg bg-surface px-4 py-3 text-sm text-on-surface-secondary">
              Loading task…
            </p>
          </div>
        )}
        {selectedTaskId && !detailTask && detailError && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-black/50">
            <div role="alert" className="space-y-3 rounded-lg bg-surface p-4">
              <p>{detailError}</p>
              <div className="flex gap-4">
                <button type="button" onClick={retryDetail} className="underline">
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDetailSelection(null);
                    queueMicrotask(() => {
                      const opener = taskDetailOpenerRef.current;
                      (opener?.isConnected ? opener : mainRef.current)?.focus();
                    });
                  }}
                  className="underline"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Modals */}
      <div className="contents" data-app-overlay>
        <QuickAddModal
          open={quickAddOpen}
          origin={route}
          onClose={() => setQuickAddOpen(false)}
          onManageTemplates={() => handleNavigate({ name: "settings", tab: "templates" })}
        />
        <SearchModal
          isOpen={searchOpen}
          onClose={() => setSearchOpen(false)}
          onSelectTask={handleSearchResult}
        />
        <CommandPalette
          commands={paletteCommands.filter((command) => commandVisible(command.id))}
          isOpen={paletteOpen}
          onClose={() => setPaletteOpen(false)}
        />
        {pluginCommand && (
          <PluginCommandDialog
            contribution={pluginCommand}
            onClose={() => setPluginCommand(null)}
            returnFocusTo={mainRef.current}
          />
        )}
        {taskMenu && (
          <ErrorBoundary
            fallback={
              <TaskMenuNotice onClose={() => setTaskMenu(null)}>
                Could not load task actions. Close and reload Junban to try again.
              </TaskMenuNotice>
            }
          >
            <Suspense
              fallback={
                <TaskMenuNotice onClose={() => setTaskMenu(null)}>
                  Loading task actions…
                </TaskMenuNotice>
              }
            >
              <TaskContextMenu
                key={taskMenu.task.id}
                target={taskMenu}
                onClose={() => setTaskMenu(null)}
                onEdit={handleSelectTask}
                onProject={(projectId) => {
                  const view =
                    catalog?.projects.find((project) => project.id === projectId)?.view ?? "list";
                  handleNavigate({
                    name: "project",
                    projectId,
                    layout:
                      view === "board" && settings?.workflow?.board_enabled === false
                        ? "list"
                        : view,
                  });
                }}
              />
            </Suspense>
          </ErrorBoundary>
        )}
        {extractOpen && <ExtractTasksModal onClose={() => setExtractOpen(false)} />}
        <AddProjectModal
          open={projectModalOpen}
          project={projectEditor && projectEditor !== "new" ? projectEditor : undefined}
          onClose={() => setProjectEditor(null)}
        />
        <DailyPlanningModal
          open={planMyDayOpen && dailyPlanningEnabled}
          onClose={() => setPlanMyDayOpen(false)}
        />
        <DailyReviewModal
          open={endOfDayOpen && dailyPlanningEnabled}
          onClose={() => setEndOfDayOpen(false)}
        />
        <WeeklyReviewModal
          open={weeklyReviewOpen && weeklyReviewEnabled}
          onClose={() => setWeeklyReviewOpen(false)}
        />
        <FocusMode
          open={focusModeActive}
          startTaskId={focusStartTaskId}
          onClose={handleCloseFocusMode}
          onPendingChange={(pending) => {
            focusMutationPendingRef.current = pending;
          }}
        />
        {settingsOpen && (
          <SettingsDialog
            tab={settingsLocation.open ? settingsLocation.tab : null}
            onNavigateTab={navigateSettings}
            onClose={closeSettings}
            returnFocusTarget={settingsOpenerRef.current}
          />
        )}
      </div>

      {/* Toasts stay outside shell isolation so Undo remains usable over detail/modals. */}
      <div className="contents" data-app-overlay>
        <ToastContainer
          toasts={toasts}
          onDismiss={dismissToast}
          onUndo={(opId) => void undo(opId)}
          onFollowHref={followToastHref}
        />
      </div>

      {/* Chord indicator */}
      <ChordIndicator chord={chord} />
    </div>
  );
  return (
    <TaskMenuContext.Provider value={setTaskMenu}>
      <TaskMenuOpenerContext.Provider value={taskMenu?.opener ?? null}>
        {shell}
      </TaskMenuOpenerContext.Provider>
    </TaskMenuContext.Provider>
  );
}
