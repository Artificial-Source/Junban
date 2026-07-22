import { useEffect, useMemo, useCallback, useRef, useState } from "react";
import { useRouting } from "./hooks/useRouting.js";
import { useTaskHandlers } from "./hooks/useTaskHandlers.js";
import { useMultiSelect } from "./hooks/useMultiSelect.js";
import { useBulkActions } from "./hooks/useBulkActions.js";
import { useKeyboardNavigation } from "./hooks/useKeyboardNavigation.js";
import { useBeforeUnloadGuard } from "./hooks/useBeforeUnloadGuard.js";
import { useReminders, type ReminderDeliverySettings } from "./hooks/useReminders.js";
import { useAppShortcuts } from "./hooks/useAppShortcuts.js";
import { useAppCommands } from "./hooks/useAppCommands.js";
import { BlockedTaskIdsContext } from "./context/BlockedTaskIdsContext.js";
import type { AppState } from "./context/AppStateContext.js";
import { useGeneralSettings, type GeneralSettings } from "./context/SettingsContext.js";
import {
  focusAfterRecoveryNoticeRemoval,
  RecoveryNoticePortal,
} from "./context/RecoveryNoticeContext.js";
import type { SettingsInitialFocus, SettingsTab } from "./views/Settings.js";
import { shortcutManager } from "./shortcutManagerInstance.js";
import { AppProviders } from "./app/AppProviders.js";
import { useTaskContextMenu } from "./app/TaskContextMenu.js";
import { useAppState } from "./app/useAppState.js";
import { useAppHandlers } from "./app/useAppHandlers.js";
import { AppLayout } from "./app/AppLayout.js";
import { AppModals } from "./app/AppModals.js";
import { createReminderTaskAction } from "./app/reminder-navigation.js";
import { beginNamedPerfSpan, endNamedPerfSpan, markPerf } from "../utils/perf.js";
import { playSound as playSoundRaw } from "../utils/sounds.js";
import { isTaskMutationApplied } from "./task-mutations.js";

function reminderDeliverySettingsFrom(snapshot: GeneralSettings): ReminderDeliverySettings {
  const soundVolume = Number.parseInt(snapshot.sound_volume, 10);
  return {
    system: snapshot.notif_browser === "true",
    toast: snapshot.notif_toast === "true",
    sound:
      snapshot.sound_enabled === "true" &&
      snapshot.sound_reminder === "true" &&
      Number.isFinite(soundVolume) &&
      soundVolume > 0,
    soundVolume: Number.isFinite(soundVolume) ? soundVolume : 0,
  };
}

function AppContent() {
  useEffect(() => {
    markPerf("junban:app-content-mounted");
  }, []);

  // ── Routing ──
  const routing = useRouting();
  const {
    currentView,
    selectedProjectId,
    selectedRouteTaskId,
    selectedPluginViewId,
    selectedFilterId,
    settingsTab,
    focusModeOpen,
    setFocusModeOpen,
    handleNavigate,
    navigationIsBlocked,
    registerNavigationBlocker,
    openSettingsTab,
  } = routing;
  const focusModeMutationPendingRef = useRef(false);
  const [focusModeMutationPending, setFocusModeMutationPending] = useState(false);

  const handleFocusModePendingChange = useCallback((pending: boolean) => {
    focusModeMutationPendingRef.current = pending;
    setFocusModeMutationPending(pending);
  }, []);

  const handleCloseFocusMode = useCallback(() => {
    if (focusModeMutationPendingRef.current) return;
    setFocusModeOpen(false);
  }, [setFocusModeOpen]);

  useEffect(() => {
    if (!focusModeOpen) return;
    return registerNavigationBlocker(() => focusModeMutationPendingRef.current);
  }, [focusModeOpen, registerNavigationBlocker]);

  // ── App state (data, UI state, computed values) ──
  const appState = useAppState(routing);
  const { authoritativeSettings: reminderSettings, refreshSettings: refreshGeneralSettings } =
    useGeneralSettings();
  const {
    featureSettings,
    projects,
    projectLoadState,
    state,
    refreshTasks,
    availableTags,
    tagLoadState,
    savedFilters,
    savedFiltersLoadState,
    savedFiltersRetryPending,
    retrySavedFilters,
    sections,
    sectionLoadState,
    taskComments,
    taskActivity,
    commentsActivityLoadState,
    blockedTaskIds,
    visibleTasks,
    inboxTaskCount,
    todayTaskCount,
    projectTaskCounts,
    projectCompletedCounts,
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
    retryOnboardingMarker,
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
    fetchProjects,
    fetchTags,
    fetchSections,
    fetchCommentsAndActivity,
  } = appState;

  // ── Task handlers ──
  const taskHandlers = useTaskHandlers(selectedProjectId, projects);
  const {
    selectedTaskId,
    setSelectedTaskId,
    selectedTask,
    handleCreateTask,
    handleToggleTask,
    handleSelectTask: selectTask,
    handleCloseDetail,
    handleUpdateTask,
    handleDeleteTask,
    handleUpdateDueDate,
    handleAddSubtask,
    handleIndent,
    handleOutdent,
    handleReorder,
  } = taskHandlers;

  // Every task-detail replacement, including reminders, custom events,
  // search/context actions, and keyboard selection, enters through the same
  // app-lifetime admission check used by route/browser navigation.
  const handleSelectTask = useCallback(
    (id: string) => {
      if (id === selectedTaskId || navigationIsBlocked()) return;
      selectTask(id);
    },
    [navigationIsBlocked, selectTask, selectedTaskId],
  );

  // ── App handlers (projects, sections, comments, etc.) ──
  const handlers = useAppHandlers({
    currentView,
    selectedProjectId,
    handleNavigate,
    handleUpdateTask,
    handleCreateTask,
    handleSelectTask,
    selectedTask,
    showToast,
    playSound,
    fetchProjects,
    fetchSections,
    fetchCommentsAndActivity,
    refreshTasks,
    setAddTaskTrigger,
    setTaskComments: appState.setTaskComments,
    setTaskActivity: appState.setTaskActivity,
    tasks: state.tasks,
  });

  // ── Task context menu ──
  const {
    contextMenu,
    setContextMenu,
    contextMenuItems,
    customDatePicker,
    setCustomDatePicker,
    handleContextMenu,
  } = useTaskContextMenu({
    tasks: state.tasks,
    projects,
    availableTags,
    handleSelectTask,
    handleToggleTask,
    handleUpdateTask,
    handleDeleteTask,
    handleDuplicateTask: handlers.handleDuplicateTask,
    handleCopyTaskLink: handlers.handleCopyTaskLink,
    handleNavigate,
  });

  useEffect(() => {
    setContextMenu(null);
    setCustomDatePicker(null);
    endNamedPerfSpan("junban:route-change", {
      view: currentView,
      projectId: selectedProjectId,
      pluginViewId: selectedPluginViewId,
      filterId: selectedFilterId,
    });
  }, [
    currentView,
    selectedProjectId,
    selectedPluginViewId,
    selectedFilterId,
    setContextMenu,
    setCustomDatePicker,
  ]);

  // ── Clear selection on view change ──
  useEffect(() => {
    setSelectedTaskId(null);
  }, [currentView, selectedProjectId, selectedPluginViewId, selectedFilterId, setSelectedTaskId]);

  // ── Multi-select & Bulk ──
  const {
    selectedIds: multiSelectedIds,
    handleMultiSelect,
    clearSelection,
  } = useMultiSelect(visibleTasks.map((t) => t.id));
  useEffect(() => {
    clearSelection();
  }, [currentView, selectedProjectId, selectedPluginViewId, selectedFilterId, clearSelection]);
  const {
    handleBulkComplete,
    handleBulkDelete,
    handleBulkMoveToProject,
    handleBulkAddTag,
    bulkMutationPending,
    bulkActionRecovery,
    retryBulkAction,
    isBulkMutationPending,
  } = useBulkActions(multiSelectedIds, clearSelection);

  // Bulk ownership lives for the AppContent lifetime rather than the transient
  // action bar. Route/history and every guarded task replacement consult the
  // synchronous ref-backed blocker, while unload follows the rendered state.
  useEffect(
    () => registerNavigationBlocker(isBulkMutationPending),
    [isBulkMutationPending, registerNavigationBlocker],
  );
  useBeforeUnloadGuard(bulkMutationPending);

  // ── Keyboard navigation ──
  useKeyboardNavigation({
    tasks: visibleTasks,
    selectedTaskId,
    onSelect: handleSelectTask,
    onOpen: handleSelectTask,
    onClose: handleCloseDetail,
    enabled: !commandPaletteOpen && selectedTask === null,
  });

  // ── Reminders ──
  const currentViewRef = useRef(currentView);
  useEffect(() => {
    currentViewRef.current = currentView;
  }, [currentView]);
  const handleReminderToast = useCallback(
    (task: { id: string; title: string }) => {
      showToast(`Reminder: ${task.title}`, {
        label: "View",
        onClick: createReminderTaskAction(
          () => currentViewRef.current,
          task.id,
          handleNavigate,
          handleSelectTask,
        ),
      });
    },
    [handleNavigate, handleSelectTask, showToast],
  );
  const handleReminderFeedback = useCallback((message: string) => showToast(message), [showToast]);
  const refreshReminderSettings = useCallback(
    async () => reminderDeliverySettingsFrom(await refreshGeneralSettings()),
    [refreshGeneralSettings],
  );
  useReminders({
    refreshSettings: refreshReminderSettings,
    onToast: handleReminderToast,
    // Unlike ordinary interaction sounds, reminder delivery must observe and
    // report AudioContext/playback rejection before acknowledging the channel.
    onSound: (batchSettings) => playSoundRaw("reminder", (batchSettings.soundVolume ?? 0) / 100),
    onFeedback: handleReminderFeedback,
    enabled: reminderSettings !== null,
  });

  // ── Shortcuts & Commands ──
  useAppShortcuts(
    setCommandPaletteOpen,
    undo,
    redo,
    setSearchOpen,
    setFocusModeOpen,
    setQuickAddOpen,
    handleNavigate,
    featureSettings.feature_chords !== "false",
    selectedTask === null,
  );
  const [settingsReturnFocusTarget, setSettingsReturnFocusTarget] = useState<HTMLElement | null>(
    null,
  );
  const [settingsInitialFocus, setSettingsInitialFocus] = useState<
    SettingsInitialFocus | undefined
  >(undefined);
  const [onboardingSuspendedForSettings, setOnboardingSuspendedForSettings] = useState(false);
  const onboardingSettingsHandoffPendingRef = useRef(false);
  const onboardingSettingsHandoffTypeRef = useRef<SettingsInitialFocus>("server-connection");
  const onboardingSettingsSuspendedRef = useRef(false);
  const onboardingSettingsRestoreFrameRef = useRef<number | null>(null);
  const rememberSettingsTrigger = useCallback(() => {
    setSettingsReturnFocusTarget(
      document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );
  }, []);
  const handleOpenSettings = useCallback(() => {
    setSettingsInitialFocus(undefined);
    rememberSettingsTrigger();
    beginNamedPerfSpan("junban:settings-open");
    setSettingsOpen(true);
  }, [rememberSettingsTrigger, setSettingsOpen]);
  const handleOpenSettingsTab = useCallback(
    (tab: SettingsTab) => {
      setSettingsInitialFocus(undefined);
      rememberSettingsTrigger();
      beginNamedPerfSpan("junban:settings-open");
      openSettingsTab(tab);
      setSettingsOpen(true);
    },
    [openSettingsTab, rememberSettingsTrigger, setSettingsOpen],
  );
  const handleOpenOnboardingServerConnectionSettings = useCallback(() => {
    // Do not write the completion marker: this is a recovery suspension, not
    // successful onboarding. The modal reports its isolation cleanup before
    // Settings is opened below.
    onboardingSettingsHandoffTypeRef.current = "server-connection";
    onboardingSettingsHandoffPendingRef.current = true;
    onboardingSettingsSuspendedRef.current = true;
    setOnboardingSuspendedForSettings(true);
    setOnboardingOpen(false);
  }, [setOnboardingOpen]);
  const handleOpenOnboardingCompleteBackupRestore = useCallback(() => {
    // Same recovery suspension pattern as Server Connection: do not write the
    // onboarding completion marker. The modal reports its isolation cleanup
    // before Settings is opened below.
    onboardingSettingsHandoffTypeRef.current = "complete-backup-restore";
    onboardingSettingsHandoffPendingRef.current = true;
    onboardingSettingsSuspendedRef.current = true;
    setOnboardingSuspendedForSettings(true);
    setOnboardingOpen(false);
  }, [setOnboardingOpen]);
  const handleOnboardingInertRemoved = useCallback(() => {
    if (!onboardingSettingsHandoffPendingRef.current) return;
    onboardingSettingsHandoffPendingRef.current = false;
    // The source action is gone, so Settings must not attempt to restore focus
    // to it when it closes.
    setSettingsReturnFocusTarget(null);
    beginNamedPerfSpan("junban:settings-open");
    setSettingsInitialFocus(onboardingSettingsHandoffTypeRef.current);
    openSettingsTab("data");
    setSettingsOpen(true);
  }, [openSettingsTab, setSettingsOpen]);
  const handleCompleteOnboarding = useCallback(() => {
    onboardingSettingsHandoffPendingRef.current = false;
    setSettingsInitialFocus(undefined);
    onboardingSettingsSuspendedRef.current = false;
    setOnboardingSuspendedForSettings(false);
    setOnboardingOpen(false);
  }, [setOnboardingOpen]);
  const handleCloseSettings = useCallback(() => {
    const returnFocusTarget = settingsReturnFocusTarget;
    setSettingsInitialFocus(undefined);
    setSettingsOpen(false);

    if (onboardingSettingsSuspendedRef.current) {
      // Settings owns focus isolation until its unmount cleanup. Restore the
      // still-uncompleted onboarding only on the following frame, after that
      // scope has released the document.
      if (onboardingSettingsRestoreFrameRef.current !== null) {
        cancelAnimationFrame(onboardingSettingsRestoreFrameRef.current);
      }
      onboardingSettingsRestoreFrameRef.current = requestAnimationFrame(() => {
        onboardingSettingsRestoreFrameRef.current = null;
        if (!onboardingSettingsSuspendedRef.current) return;
        onboardingSettingsSuspendedRef.current = false;
        setOnboardingOpen(true);
        setOnboardingSuspendedForSettings(false);
      });
      return;
    }

    // The mobile Settings trigger lives in the navigation drawer. Reopen that
    // drawer before the final focus handoff so the exact trigger is available
    // and visible again.
    if (isMobile && returnFocusTarget?.closest('[role="dialog"][aria-label="Navigation drawer"]')) {
      setDrawerOpen(true);
      requestAnimationFrame(() => {
        if (returnFocusTarget.isConnected) returnFocusTarget.focus({ preventScroll: true });
      });
    }
  }, [isMobile, setDrawerOpen, setOnboardingOpen, setSettingsOpen, settingsReturnFocusTarget]);
  useEffect(
    () => () => {
      if (onboardingSettingsRestoreFrameRef.current !== null) {
        cancelAnimationFrame(onboardingSettingsRestoreFrameRef.current);
      }
    },
    [],
  );
  const commands = useAppCommands(
    handleNavigate,
    handleOpenSettingsTab,
    setFocusModeOpen,
    setTemplateSelectorOpen,
    projects,
    pluginCommands,
    executeCommand,
    setQuickAddOpen,
    setExtractTasksOpen,
  );

  // ── Task detail nav ──
  const selectedTaskIdx = selectedTask
    ? visibleTasks.findIndex((t) => t.id === selectedTask.id)
    : -1;
  const selectedTaskProjectName = useMemo(() => {
    if (!selectedTask) return "Inbox";
    if (selectedTask.projectId)
      return projects.find((p) => p.id === selectedTask.projectId)?.name ?? "Inbox";
    return "Inbox";
  }, [selectedTask, projects]);

  // ── AppState context value ──
  const appStateValue: AppState = useMemo(
    () => ({
      currentView,
      projects,
      projectLoadState,
      retryProjects: () => void fetchProjects(),
      selectedProjectId,
      selectedRouteTaskId,
      selectedPluginViewId,
      selectedFilterId,
      selectedTaskId,
      multiSelectedIds,
      featureSettings,
      pluginViews,
      sections,
      sectionLoadState,
      retrySections: () => {
        if (selectedProjectId) void fetchSections(selectedProjectId);
      },
      availableTags,
      tagLoadState,
      retryTags: () => void fetchTags(),
      tasks: state.tasks,
    }),
    [
      currentView,
      projects,
      projectLoadState,
      fetchProjects,
      selectedProjectId,
      selectedRouteTaskId,
      selectedPluginViewId,
      selectedFilterId,
      selectedTaskId,
      multiSelectedIds,
      featureSettings,
      pluginViews,
      sections,
      sectionLoadState,
      fetchSections,
      availableTags,
      tagLoadState,
      fetchTags,
      state.tasks,
    ],
  );

  return (
    <BlockedTaskIdsContext.Provider value={blockedTaskIds}>
      {multiSelectedIds.size === 0 && (bulkMutationPending || bulkActionRecovery) && (
        <RecoveryNoticePortal>
          <div
            role={bulkMutationPending ? "status" : "alert"}
            aria-busy={bulkMutationPending || undefined}
            className="pointer-events-auto flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/60 bg-amber-950 px-4 py-3 text-sm text-amber-50 shadow-xl"
          >
            <span>
              {bulkMutationPending
                ? "Bulk task changes are still saving."
                : bulkActionRecovery?.message}
            </span>
            {bulkActionRecovery && (
              <button
                type="button"
                onClick={() => {
                  void retryBulkAction().then((outcome) => {
                    if (isTaskMutationApplied(outcome)) focusAfterRecoveryNoticeRemoval();
                  });
                }}
                disabled={bulkMutationPending}
                className="min-h-6 shrink-0 rounded bg-white/10 px-2 py-1 font-medium hover:bg-white/20 disabled:cursor-wait disabled:opacity-60"
              >
                {bulkActionRecovery.actionLabel}
              </button>
            )}
          </div>
        </RecoveryNoticePortal>
      )}
      {onboardingMarkerLoadState.status === "error" && (
        <RecoveryNoticePortal>
          <div
            role={onboardingMarkerRetryPending ? "status" : "alert"}
            aria-busy={onboardingMarkerRetryPending || undefined}
            className="pointer-events-auto flex items-start justify-between gap-4 rounded-xl border border-amber-400/60 bg-amber-950 px-4 py-3 text-sm text-amber-50 shadow-xl"
          >
            <span>
              {onboardingMarkerRetryPending
                ? "Retrying setup status."
                : "Junban could not determine whether setup is complete."}
              {onboardingMarkerLoadState.error && !onboardingMarkerRetryPending
                ? ` ${onboardingMarkerLoadState.error}`
                : ""}
            </span>
            <button
              type="button"
              className="shrink-0 rounded bg-white/10 px-2 py-1 font-medium hover:bg-white/20 disabled:cursor-wait disabled:opacity-60"
              onClick={() => {
                void retryOnboardingMarker().then((succeeded) => {
                  if (succeeded) focusAfterRecoveryNoticeRemoval();
                });
              }}
              disabled={onboardingMarkerRetryPending}
            >
              Retry setup status
            </button>
          </div>
        </RecoveryNoticePortal>
      )}
      {savedFiltersLoadState.status === "error" && (
        <RecoveryNoticePortal>
          <div
            role={savedFiltersRetryPending ? "status" : "alert"}
            aria-busy={savedFiltersRetryPending || undefined}
            className="pointer-events-auto flex items-start justify-between gap-4 rounded-xl border border-amber-400/60 bg-amber-950 px-4 py-3 text-sm text-amber-50 shadow-xl"
          >
            <span>
              {savedFiltersRetryPending
                ? "Retrying saved filters."
                : savedFiltersLoadState.hasData
                  ? "Saved filters could not be refreshed. The last known filters are shown."
                  : "Saved filters could not be loaded."}
              {savedFiltersLoadState.error && !savedFiltersRetryPending
                ? ` ${savedFiltersLoadState.error}`
                : ""}
            </span>
            <button
              type="button"
              className="shrink-0 rounded bg-white/10 px-2 py-1 font-medium hover:bg-white/20 disabled:cursor-wait disabled:opacity-60"
              onClick={() => {
                void retrySavedFilters().then((succeeded) => {
                  if (succeeded) focusAfterRecoveryNoticeRemoval();
                });
              }}
              disabled={savedFiltersRetryPending}
            >
              Retry saved filters
            </button>
          </div>
        </RecoveryNoticePortal>
      )}
      <AppLayout
        currentView={currentView}
        selectedProjectId={selectedProjectId}
        selectedRouteTaskId={selectedRouteTaskId}
        selectedPluginViewId={selectedPluginViewId}
        selectedFilterId={selectedFilterId}
        tasks={state.tasks}
        projects={projects}
        availableTags={availableTags}
        hasLoaded={state.hasLoaded}
        tagLoadState={tagLoadState}
        onRetryTags={() => void fetchTags()}
        loading={state.loading}
        loadError={state.loadError}
        refreshError={state.refreshError}
        onRetryTasks={refreshTasks}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
        panels={panels}
        pluginViews={pluginViews}
        builtinPluginIds={builtinPluginIds}
        savedFilters={savedFilters}
        projectTaskCounts={projectTaskCounts}
        projectCompletedCounts={projectCompletedCounts}
        inboxTaskCount={inboxTaskCount}
        todayTaskCount={todayTaskCount}
        isMobile={isMobile}
        drawerOpen={drawerOpen}
        setDrawerOpen={setDrawerOpen}
        multiSelectedIds={multiSelectedIds}
        handleBulkComplete={handleBulkComplete}
        handleBulkDelete={handleBulkDelete}
        handleBulkMoveToProject={handleBulkMoveToProject}
        handleBulkAddTag={handleBulkAddTag}
        bulkMutationPending={bulkMutationPending}
        bulkActionRecovery={bulkActionRecovery}
        onRetryBulkAction={retryBulkAction}
        clearSelection={clearSelection}
        selectedTask={selectedTask ?? null}
        selectedTaskIdx={selectedTaskIdx}
        selectedTaskProjectName={selectedTaskProjectName}
        visibleTasks={visibleTasks}
        taskComments={taskComments}
        taskActivity={taskActivity}
        commentsActivityLoadState={commentsActivityLoadState}
        onRetryCommentsActivity={() => {
          if (selectedTask) void fetchCommentsAndActivity(selectedTask.id);
        }}
        handleNavigate={handleNavigate}
        registerNavigationBlocker={registerNavigationBlocker}
        handleOpenSettings={handleOpenSettings}
        handleAddTask={handlers.handleAddTask}
        handleOpenVoice={handlers.handleOpenVoice}
        handleCreateTask={handleCreateTask}
        handleToggleTask={handleToggleTask}
        handleSelectTask={handleSelectTask}
        handleUpdateTask={handleUpdateTask}
        handleDeleteTask={handleDeleteTask}
        handleMultiSelect={handleMultiSelect}
        handleReorder={handleReorder}
        handleAddSubtask={handleAddSubtask}
        handleUpdateDueDate={handleUpdateDueDate}
        handleContextMenu={handleContextMenu}
        handleCreateSection={handlers.handleCreateSection}
        handleUpdateSection={handlers.handleUpdateSection}
        handleDeleteSection={handlers.handleDeleteSection}
        handleMoveTask={handlers.handleMoveTask}
        handleCloseDetail={handleCloseDetail}
        handleIndent={handleIndent}
        handleOutdent={handleOutdent}
        handleAddComment={handlers.handleAddComment}
        handleUpdateComment={handlers.handleUpdateComment}
        handleDeleteComment={handlers.handleDeleteComment}
        addTaskTrigger={addTaskTrigger}
        handleOpenSettingsTab={handleOpenSettingsTab}
        setSearchOpen={setSearchOpen}
        setProjectModalOpen={setProjectModalOpen}
        appState={appStateValue}
      >
        <AppModals
          settingsOpen={settingsOpen}
          settingsTab={settingsTab}
          settingsInitialFocus={settingsInitialFocus}
          settingsReturnFocusTarget={settingsReturnFocusTarget}
          onCloseSettings={handleCloseSettings}
          focusModeOpen={focusModeOpen}
          tasks={state.tasks}
          handleToggleTask={handleToggleTask}
          onCloseFocusMode={handleCloseFocusMode}
          onFocusModePendingChange={handleFocusModePendingChange}
          focusModeMutationPending={focusModeMutationPending}
          templateSelectorOpen={templateSelectorOpen}
          onCloseTemplateSelector={() => setTemplateSelectorOpen(false)}
          refreshTasks={refreshTasks}
          commands={commands}
          commandPaletteOpen={commandPaletteOpen}
          onCloseCommandPalette={() => setCommandPaletteOpen(false)}
          featureChordsEnabled={featureSettings.feature_chords !== "false"}
          searchOpen={searchOpen}
          onCloseSearch={() => setSearchOpen(false)}
          projects={projects}
          handleSelectTask={handleSelectTask}
          projectModalOpen={projectModalOpen}
          onCloseProjectModal={() => setProjectModalOpen(false)}
          handleCreateProject={handlers.handleCreateProject}
          quickAddOpen={quickAddOpen}
          onCloseQuickAdd={() => setQuickAddOpen(false)}
          handleCreateTask={handleCreateTask}
          extractTasksOpen={extractTasksOpen}
          onCloseExtractTasks={() => setExtractTasksOpen(false)}
          handleExtractedTasksCreate={handlers.handleExtractedTasksCreate}
          onboardingOpen={onboardingOpen}
          onboardingSuspendedForSettings={onboardingSuspendedForSettings}
          onCompleteOnboarding={handleCompleteOnboarding}
          onRequestOpenServerConnectionSettings={handleOpenOnboardingServerConnectionSettings}
          onRequestOpenCompleteBackupRestore={handleOpenOnboardingCompleteBackupRestore}
          onOnboardingInertRemoved={handleOnboardingInertRemoved}
          handleOpenSettingsTab={handleOpenSettingsTab}
          toast={toast}
          dismissToast={dismissToast}
          onToastActionPendingChange={setToastActionPending}
          contextMenu={contextMenu}
          contextMenuItems={contextMenuItems}
          setContextMenu={setContextMenu}
          customDatePicker={customDatePicker}
          setCustomDatePicker={setCustomDatePicker}
          handleUpdateTask={handleUpdateTask}
        />
      </AppLayout>
    </BlockedTaskIdsContext.Provider>
  );
}

export { shortcutManager };

export function App() {
  return (
    <AppProviders>
      <AppContent />
    </AppProviders>
  );
}
