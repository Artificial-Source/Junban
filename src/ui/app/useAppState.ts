import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useTaskContext } from "../context/TaskContext.js";
import { usePluginContext } from "../context/PluginContext.js";
import { useUndoContext } from "../context/UndoContext.js";
import { useGeneralSettings } from "../context/SettingsContext.js";
import { useIsMobile } from "../hooks/useIsMobile.js";
import { useSoundEffect } from "../hooks/useSoundEffect.js";
import { useNudges } from "../hooks/useNudges.js";
import { useGlobalShortcut } from "../hooks/useGlobalShortcut.js";
import { useQuickCaptureWindow } from "../hooks/useQuickCaptureWindow.js";
import { listTaskRelations } from "../api/tasks.js";
import { listProjects, listTags } from "../api/projects.js";
import { listSections } from "../api/sections.js";
import { listTaskActivity, listTaskComments } from "../api/comments.js";
import { getAppSetting } from "../api/settings.js";
import { calendarDayKey } from "../../utils/calendar-day.js";
import { toDateKey } from "../../utils/format-date.js";
import { isTauri } from "../../utils/tauri.js";
import { AI_DATA_MUTATED_EVENT } from "../context/ai-events.js";
import { recordDiagnostic } from "../../utils/diagnostics.js";
import { sanitizeUrlsInTextForLogging } from "../../utils/url-sanitizer.js";
import type { DataLoadState, ScopedDataLoadState } from "../context/AppStateContext.js";
import type {
  Project as ProjectType,
  Section,
  TaskComment,
  TaskActivity,
} from "../../core/types.js";
import type { View } from "../hooks/useRouting.js";
import {
  adoptSavedFiltersSnapshot,
  getSavedFiltersCoordinatorState,
  getSavedFiltersWriteGeneration,
  parseSavedFilters,
  SAVED_FILTERS_CHANGED_EVENT,
  SAVED_FILTERS_KEY,
  type SavedFilter,
} from "../saved-filters.js";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "junban.ui.sidebar.collapsed";

function dataLoadError(error: unknown): string {
  return sanitizeUrlsInTextForLogging(
    error instanceof Error ? error.message : "Data is temporarily unavailable",
  );
}

/**
 * Encapsulates all app-level UI state, data fetching, and computed values.
 * Consumes context hooks and returns everything AppContent needs.
 */
export function useAppState(routing: {
  currentView: View;
  selectedProjectId: string | null;
  selectedRouteTaskId: string | null;
  selectedPluginViewId: string | null;
  selectedFilterId: string | null;
  focusModeOpen: boolean;
}) {
  const {
    currentView,
    selectedProjectId,
    selectedRouteTaskId,
    selectedPluginViewId,
    selectedFilterId,
    focusModeOpen,
  } = routing;

  const { settings: featureSettings } = useGeneralSettings();
  const [projects, setProjects] = useState<ProjectType[]>([]);
  const [projectLoadState, setProjectLoadState] = useState<DataLoadState>({
    status: "loading",
    hasData: false,
    error: null,
  });
  const [tagLoadState, setTagLoadState] = useState<DataLoadState>({
    status: "loading",
    hasData: false,
    error: null,
  });
  const projectRequestSequence = useRef(0);
  const tagRequestSequence = useRef(0);

  // ── UI state ──
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "1";
  });
  const isMobile = useIsMobile();
  const playSound = useSoundEffect();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const hasDeferredBlockedTaskIdsRef = useRef(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [templateSelectorOpen, setTemplateSelectorOpen] = useState(false);
  const [availableTags, setAvailableTags] = useState<string[]>([]);
  const [addTaskTrigger, setAddTaskTrigger] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [extractTasksOpen, setExtractTasksOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingMarkerLoadState, setOnboardingMarkerLoadState] = useState<{
    status: "loading" | "ready" | "error";
    error: string | null;
  }>({ status: "loading", error: null });
  const [onboardingMarkerRetryPending, setOnboardingMarkerRetryPending] = useState(false);
  const onboardingMarkerRequestSequence = useRef(0);
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>(
    () => getSavedFiltersCoordinatorState().snapshot ?? [],
  );
  const [savedFiltersLoadState, setSavedFiltersLoadState] = useState<DataLoadState>(() => {
    const hasData = getSavedFiltersCoordinatorState().snapshot !== null;
    return { status: hasData ? "ready" : "loading", hasData, error: null };
  });
  const [savedFiltersRetryPending, setSavedFiltersRetryPending] = useState(false);
  const savedFiltersRequestSequence = useRef(0);
  const savedFiltersHasDataRef = useRef(getSavedFiltersCoordinatorState().snapshot !== null);
  const [sections, setSections] = useState<Section[]>([]);
  const [sectionLoadState, setSectionLoadState] = useState<ScopedDataLoadState>({
    status: "ready",
    hasData: true,
    error: null,
    scopeId: null,
  });
  const sectionScopeRef = useRef<string | null>(null);
  const sectionHasDataRef = useRef(true);
  const sectionRequestSequence = useRef(0);
  const [taskComments, setTaskComments] = useState<TaskComment[]>([]);
  const [taskActivity, setTaskActivity] = useState<TaskActivity[]>([]);
  const [commentsActivityLoadState, setCommentsActivityLoadState] = useState<ScopedDataLoadState>({
    status: "ready",
    hasData: true,
    error: null,
    scopeId: null,
  });
  const commentsActivityScopeRef = useRef<string | null>(null);
  const commentsActivityHasDataRef = useRef(true);
  const lastKnownCommentsRef = useRef<TaskComment[]>([]);
  const lastKnownActivityRef = useRef<TaskActivity[]>([]);
  const commentsActivityRequestSequence = useRef(0);
  const [blockedTaskIds, setBlockedTaskIds] = useState<Set<string>>(new Set());

  // ── Context hooks ──
  const { state, refreshTasks, createTask } = useTaskContext();
  const { undo, redo, toast, dismissToast, setToastActionPending, showToast } = useUndoContext();
  const {
    plugins,
    commands: pluginCommands,
    panels,
    views: pluginViews,
    executeCommand,
  } = usePluginContext();
  const builtinPluginIds = useMemo(
    () => new Set(plugins.filter((p) => p.builtin).map((p) => p.id)),
    [plugins],
  );

  // ── Data fetching ──
  const fetchProjects = useCallback(async () => {
    const requestSequence = ++projectRequestSequence.current;
    setProjectLoadState((current) => ({
      status: "loading",
      hasData: current.hasData,
      error: null,
    }));
    try {
      const nextProjects = await listProjects();
      if (requestSequence !== projectRequestSequence.current) return;
      setProjects(nextProjects);
      setProjectLoadState({ status: "ready", hasData: true, error: null });
    } catch (error) {
      if (requestSequence !== projectRequestSequence.current) return;
      const message = dataLoadError(error);
      setProjectLoadState((current) => ({
        status: "error",
        hasData: current.hasData,
        error: message,
      }));
      recordDiagnostic(
        "ui-data",
        "Projects could not be refreshed; last-known data was retained",
        { error: message },
        "warn",
      );
    }
  }, []);

  const fetchTags = useCallback(async () => {
    const requestSequence = ++tagRequestSequence.current;
    setTagLoadState((current) => ({
      status: "loading",
      hasData: current.hasData,
      error: null,
    }));
    try {
      const tags = await listTags();
      if (requestSequence !== tagRequestSequence.current) return;
      setAvailableTags(tags.map((tag) => tag.name));
      setTagLoadState({ status: "ready", hasData: true, error: null });
    } catch (error) {
      if (requestSequence !== tagRequestSequence.current) return;
      const message = dataLoadError(error);
      setTagLoadState((current) => ({
        status: "error",
        hasData: current.hasData,
        error: message,
      }));
      recordDiagnostic(
        "ui-data",
        "Tags could not be refreshed; last-known data was retained",
        { error: message },
        "warn",
      );
    }
  }, []);

  const fetchBlockedTaskIds = useCallback(async () => {
    try {
      const relations = await listTaskRelations();
      const blocked = new Set<string>();
      for (const r of relations) blocked.add(r.relatedTaskId);
      setBlockedTaskIds(blocked);
    } catch {
      /* Non-critical */
    }
  }, []);

  const taskCount = state.tasks.length;
  useEffect(() => {
    fetchProjects();
    fetchTags();
  }, [taskCount, fetchProjects, fetchTags]);

  useEffect(() => {
    const run = () => {
      void fetchBlockedTaskIds();
    };

    if (hasDeferredBlockedTaskIdsRef.current) {
      run();
      return;
    }

    let idleHandle: number | null = null;
    let timeoutHandle: ReturnType<typeof globalThis.setTimeout> | null = null;

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleHandle = window.requestIdleCallback(run, { timeout: 600 });
    } else {
      timeoutHandle = globalThis.setTimeout(run, 150);
    }

    return () => {
      if (idleHandle !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle !== null) {
        globalThis.clearTimeout(timeoutHandle);
      }
      hasDeferredBlockedTaskIdsRef.current = true;
    };
  }, [taskCount, fetchBlockedTaskIds]);
  useEffect(() => {
    const handleAIDataMutation = () => {
      fetchProjects();
      fetchTags();
    };

    window.addEventListener(AI_DATA_MUTATED_EVENT, handleAIDataMutation);
    return () => window.removeEventListener(AI_DATA_MUTATED_EVENT, handleAIDataMutation);
  }, [fetchProjects, fetchTags]);
  useEffect(() => {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, sidebarCollapsed ? "1" : "0");
  }, [sidebarCollapsed]);
  const loadOnboardingMarker = useCallback(async (recoveryRetry = false) => {
    const sequence = ++onboardingMarkerRequestSequence.current;
    if (recoveryRetry) setOnboardingMarkerRetryPending(true);
    else setOnboardingMarkerLoadState({ status: "loading", error: null });
    try {
      const value = await getAppSetting("onboarding_completed");
      if (sequence !== onboardingMarkerRequestSequence.current) return false;
      setOnboardingMarkerLoadState({ status: "ready", error: null });
      // Only an acknowledged persisted "true" marker closes setup. Every
      // successful read decides both directions; failures leave the prior
      // decision untouched and surface retry instead of silently skipping it.
      setOnboardingOpen(value !== "true");
      return true;
    } catch (error) {
      if (sequence !== onboardingMarkerRequestSequence.current) return false;
      const message = dataLoadError(error);
      setOnboardingMarkerLoadState({ status: "error", error: message });
      recordDiagnostic(
        "onboarding",
        "Onboarding completion status could not be loaded",
        { error: message },
        "warn",
      );
      return false;
    } finally {
      if (recoveryRetry) setOnboardingMarkerRetryPending(false);
    }
  }, []);

  useEffect(() => {
    const run = () => void loadOnboardingMarker();
    let idleHandle: number | null = null;
    let timeoutHandle: ReturnType<typeof globalThis.setTimeout> | null = null;

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleHandle = window.requestIdleCallback(run, { timeout: 500 });
    } else {
      timeoutHandle = globalThis.setTimeout(run, 150);
    }

    return () => {
      onboardingMarkerRequestSequence.current += 1;
      if (idleHandle !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle !== null) globalThis.clearTimeout(timeoutHandle);
    };
  }, [loadOnboardingMarker]);

  const fetchSavedFilters = useCallback(async (recoveryRetry = false) => {
    const sequence = ++savedFiltersRequestSequence.current;
    const writeGeneration = getSavedFiltersWriteGeneration();
    if (recoveryRetry) setSavedFiltersRetryPending(true);
    else {
      setSavedFiltersLoadState((current) => ({
        status: "loading",
        hasData: current.hasData,
        error: null,
      }));
    }
    try {
      const value = await getAppSetting(SAVED_FILTERS_KEY);
      const parsed = parseSavedFilters(value);
      if (
        sequence !== savedFiltersRequestSequence.current ||
        writeGeneration !== getSavedFiltersWriteGeneration()
      )
        return false;

      const adopted = adoptSavedFiltersSnapshot(parsed, writeGeneration);
      const coordinatorSnapshot = getSavedFiltersCoordinatorState().snapshot;
      if (!adopted && coordinatorSnapshot === null) return false;

      const authoritative = coordinatorSnapshot ?? parsed;
      savedFiltersHasDataRef.current = true;
      setSavedFilters(authoritative);
      setSavedFiltersLoadState({ status: "ready", hasData: true, error: null });
      return true;
    } catch (error) {
      if (
        sequence !== savedFiltersRequestSequence.current ||
        writeGeneration !== getSavedFiltersWriteGeneration()
      )
        return false;
      const message = dataLoadError(error);
      setSavedFiltersLoadState((current) => ({
        status: "error",
        hasData: current.hasData,
        error: message,
      }));
      recordDiagnostic(
        "ui-data",
        "Saved filters could not be refreshed; last-known data was retained",
        { error: message },
        "warn",
      );
      return false;
    } finally {
      if (recoveryRetry) setSavedFiltersRetryPending(false);
    }
  }, []);

  useEffect(() => {
    const handleSavedFiltersChanged = (
      event: WindowEventMap[typeof SAVED_FILTERS_CHANGED_EVENT],
    ) => {
      // Queuing a mutation fences reads immediately. Applied, failed, and
      // recovered transitions all carry the coordinator's latest authority.
      // A definite pre-commit failure retains its descriptor in the app-lifetime
      // coordinator while this app-level/sidebar snapshot stays acknowledged.
      savedFiltersRequestSequence.current += 1;
      setSavedFiltersRetryPending(false);

      if (event.detail.snapshot !== null) {
        savedFiltersHasDataRef.current = true;
        setSavedFilters(event.detail.snapshot.map((filter) => ({ ...filter })));
        setSavedFiltersLoadState({ status: "ready", hasData: true, error: null });
      } else if (event.detail.transition === "failed") {
        void fetchSavedFilters();
      }
    };

    window.addEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
    return () => window.removeEventListener(SAVED_FILTERS_CHANGED_EVENT, handleSavedFiltersChanged);
  }, [fetchSavedFilters]);

  useEffect(() => {
    const run = () => void fetchSavedFilters();
    let idleHandle: number | null = null;
    let timeoutHandle: ReturnType<typeof globalThis.setTimeout> | null = null;

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleHandle = window.requestIdleCallback(run, { timeout: 750 });
    } else {
      timeoutHandle = globalThis.setTimeout(run, 200);
    }

    return () => {
      savedFiltersRequestSequence.current += 1;
      if (idleHandle !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle !== null) globalThis.clearTimeout(timeoutHandle);
    };
  }, [fetchSavedFilters]);
  useEffect(() => {
    setDrawerOpen(false);
  }, [currentView, selectedProjectId, selectedPluginViewId, selectedFilterId]);

  const fetchSections = useCallback(async (projectId: string) => {
    const requestSequence = ++sectionRequestSequence.current;
    const sameScope = sectionScopeRef.current === projectId;
    if (!sameScope) {
      sectionScopeRef.current = projectId;
      sectionHasDataRef.current = false;
      setSections([]);
    }
    setSectionLoadState({
      status: "loading",
      hasData: sameScope && sectionHasDataRef.current,
      error: null,
      scopeId: projectId,
    });
    try {
      const nextSections = await listSections(projectId);
      if (requestSequence !== sectionRequestSequence.current) return;
      setSections(nextSections);
      sectionHasDataRef.current = true;
      setSectionLoadState({
        status: "ready",
        hasData: true,
        error: null,
        scopeId: projectId,
      });
    } catch (error) {
      if (requestSequence !== sectionRequestSequence.current) return;
      const message = dataLoadError(error);
      setSectionLoadState({
        status: "error",
        hasData: sectionHasDataRef.current,
        error: message,
        scopeId: projectId,
      });
      recordDiagnostic(
        "ui-data",
        "Project sections could not be refreshed; last-known data was retained",
        { error: message },
        "warn",
      );
    }
  }, []);
  useEffect(() => {
    if (currentView === "project" && selectedProjectId) {
      void fetchSections(selectedProjectId);
    } else {
      sectionRequestSequence.current += 1;
      sectionScopeRef.current = null;
      sectionHasDataRef.current = true;
      setSections([]);
      setSectionLoadState({
        status: "ready",
        hasData: true,
        error: null,
        scopeId: null,
      });
    }
  }, [currentView, selectedProjectId, fetchSections]);

  const fetchCommentsAndActivity = useCallback(async (taskId: string) => {
    const requestSequence = ++commentsActivityRequestSequence.current;
    const sameScope = commentsActivityScopeRef.current === taskId;
    if (!sameScope) {
      commentsActivityScopeRef.current = taskId;
      commentsActivityHasDataRef.current = false;
      lastKnownCommentsRef.current = [];
      lastKnownActivityRef.current = [];
      setTaskComments([]);
      setTaskActivity([]);
    } else if (commentsActivityHasDataRef.current) {
      // Closing the detail panel clears its render state. Restore the scoped
      // last-known snapshot when the same task is reopened or refreshed.
      setTaskComments(lastKnownCommentsRef.current);
      setTaskActivity(lastKnownActivityRef.current);
    }
    setCommentsActivityLoadState({
      status: "loading",
      hasData: sameScope && commentsActivityHasDataRef.current,
      error: null,
      scopeId: taskId,
    });
    try {
      const [comments, activity] = await Promise.all([
        listTaskComments(taskId),
        listTaskActivity(taskId),
      ]);
      if (requestSequence !== commentsActivityRequestSequence.current) return;
      setTaskComments(comments);
      setTaskActivity(activity);
      lastKnownCommentsRef.current = comments;
      lastKnownActivityRef.current = activity;
      commentsActivityHasDataRef.current = true;
      setCommentsActivityLoadState({
        status: "ready",
        hasData: true,
        error: null,
        scopeId: taskId,
      });
    } catch (error) {
      if (requestSequence !== commentsActivityRequestSequence.current) return;
      const message = dataLoadError(error);
      setCommentsActivityLoadState({
        status: "error",
        hasData: commentsActivityHasDataRef.current,
        error: message,
        scopeId: taskId,
      });
      recordDiagnostic(
        "ui-data",
        "Task comments or activity could not be refreshed; last-known data was retained",
        { error: message },
        "warn",
      );
    }
  }, []);

  // ── Visible tasks ──
  const visibleTasks = useMemo(() => {
    const tasks = state.tasks;
    switch (currentView) {
      case "inbox":
        return tasks.filter((t) => t.status === "pending" && !t.projectId);
      case "today": {
        const today = toDateKey(new Date());
        return tasks.filter(
          (t) => t.status === "pending" && t.dueDate && calendarDayKey(t.dueDate) === today,
        );
      }
      case "upcoming":
        return tasks
          .filter((t) => t.status === "pending" && t.dueDate)
          .sort((a, b) =>
            (calendarDayKey(a.dueDate!) ?? a.dueDate!).localeCompare(
              calendarDayKey(b.dueDate!) ?? b.dueDate!,
            ),
          );
      case "project":
        return tasks.filter((t) => t.status === "pending" && t.projectId === selectedProjectId);
      default:
        return [];
    }
  }, [state.tasks, currentView, selectedProjectId]);

  // ── Badge counts ──
  const inboxTaskCount = useMemo(
    () => state.tasks.filter((t) => t.status === "pending" && !t.projectId).length,
    [state.tasks],
  );
  const todayTaskCount = useMemo(() => {
    const today = toDateKey(new Date());
    return state.tasks.filter(
      (t) => t.status === "pending" && t.dueDate && calendarDayKey(t.dueDate) === today,
    ).length;
  }, [state.tasks]);
  const projectTaskCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of state.tasks) {
      if (t.status === "pending" && t.projectId)
        counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
    }
    return counts;
  }, [state.tasks]);
  const projectCompletedCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of state.tasks) {
      if (t.status === "completed" && t.projectId)
        counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
    }
    return counts;
  }, [state.tasks]);

  // ── Smart nudges ──
  const { activeNudges, dismiss: dismissNudge } = useNudges({
    tasks: state.tasks,
    settings: featureSettings,
  });
  const shownNudgeRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeNudges.length === 0) {
      shownNudgeRef.current = null;
      return;
    }
    const next = activeNudges[0];
    if (shownNudgeRef.current === next.id) return;
    shownNudgeRef.current = next.id;
    showToast(next.message, { label: "Dismiss", onClick: () => dismissNudge(next.id) });
    const timer = setTimeout(() => dismissNudge(next.id), 8000);
    return () => clearTimeout(timer);
  }, [activeNudges, showToast, dismissNudge]);

  // ── Global Quick Capture (Tauri only) ──
  const { showWindow: showCaptureWindow } = useQuickCaptureWindow();

  useGlobalShortcut(
    featureSettings.quick_capture_hotkey,
    showCaptureWindow,
    featureSettings.quick_capture_enabled === "true" && isTauri(),
  );

  // ── Document title ──
  const appTitle = useMemo(() => {
    if (focusModeOpen) return "Focus Mode - Junban";
    switch (currentView) {
      case "inbox":
        return "Inbox - Junban";
      case "today":
        return "Today - Junban";
      case "upcoming":
        return "Upcoming - Junban";
      case "project": {
        const p = projects.find((p) => p.id === selectedProjectId);
        return p ? `${p.name} - Junban` : "Project - Junban";
      }
      case "plugin-view": {
        const v = pluginViews.find((v) => v.id === selectedPluginViewId);
        return v ? `${v.name} - Junban` : "Custom View - Junban";
      }
      case "task": {
        const t = selectedRouteTaskId
          ? state.tasks.find((tk) => tk.id === selectedRouteTaskId)
          : null;
        return t ? `${t.title} - Junban` : "Task - Junban";
      }
      case "filters-labels":
        return "Filters & Labels - Junban";
      case "filter": {
        const f = savedFilters.find((f) => f.id === selectedFilterId);
        return f ? `${f.name} - Junban` : "Filter - Junban";
      }
      case "ai-chat":
        return "AI Chat - Junban";
      default:
        return "Junban";
    }
  }, [
    focusModeOpen,
    currentView,
    projects,
    selectedProjectId,
    selectedRouteTaskId,
    state.tasks,
    pluginViews,
    selectedPluginViewId,
    selectedFilterId,
    savedFilters,
  ]);

  useEffect(() => {
    document.title = appTitle;
  }, [appTitle]);

  return {
    // Feature settings
    featureSettings,

    // Data
    projects,
    projectLoadState,
    state,
    refreshTasks,
    createTask,
    availableTags,
    tagLoadState,
    savedFilters,
    savedFiltersLoadState,
    savedFiltersRetryPending,
    retrySavedFilters: () => fetchSavedFilters(true),
    sections,
    sectionLoadState,
    taskComments,
    setTaskComments,
    taskActivity,
    setTaskActivity,
    commentsActivityLoadState,
    blockedTaskIds,
    visibleTasks,

    // Badge counts
    inboxTaskCount,
    todayTaskCount,
    projectTaskCounts,
    projectCompletedCounts,

    // UI state
    commandPaletteOpen,
    setCommandPaletteOpen,
    sidebarCollapsed,
    setSidebarCollapsed,
    isMobile,
    playSound,
    drawerOpen,
    setDrawerOpen,
    settingsOpen,
    setSettingsOpen,
    templateSelectorOpen,
    setTemplateSelectorOpen,
    addTaskTrigger,
    setAddTaskTrigger,
    searchOpen,
    setSearchOpen,
    projectModalOpen,
    setProjectModalOpen,
    quickAddOpen,
    setQuickAddOpen,
    extractTasksOpen,
    setExtractTasksOpen,
    onboardingOpen,
    setOnboardingOpen,
    onboardingMarkerLoadState,
    onboardingMarkerRetryPending,
    retryOnboardingMarker: () => loadOnboardingMarker(true),

    // Context values
    undo,
    redo,
    toast,
    dismissToast,
    setToastActionPending,
    showToast,
    pluginCommands,
    panels,
    pluginViews,
    executeCommand,
    builtinPluginIds,

    // Fetchers
    fetchProjects,
    fetchTags,
    fetchSections,
    fetchCommentsAndActivity,
  };
}
