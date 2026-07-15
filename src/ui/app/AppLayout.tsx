import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ErrorBoundary } from "../components/ErrorBoundary.js";
import { Sidebar } from "../components/Sidebar.js";
import { Breadcrumb, type BreadcrumbItem } from "../components/Breadcrumb.js";
import { ViewSkeleton } from "../components/Skeleton.js";
import {
  AppStateProvider,
  type AppState,
  type DataLoadState,
  type ScopedDataLoadState,
} from "../context/AppStateContext.js";
import { ViewRenderer } from "./ViewRenderer.js";
import type {
  Task,
  Project as ProjectType,
  TaskComment,
  TaskActivity,
  UpdateTaskInput,
} from "../../core/types.js";
import type { RegisterNavigationBlocker, View } from "../hooks/useRouting.js";
import type { ViewInfo, PanelInfo } from "../api/plugins.js";
import type { ParsedTaskInput } from "./ViewRenderer.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { BulkActionRecovery } from "../hooks/useBulkActions.js";
import { isTaskMutationApplied, type TaskMutationOutcome } from "../task-mutations.js";
import { focusAfterRecoveryNoticeRemoval } from "../context/RecoveryNoticeContext.js";
import type { SettingsTab } from "../views/settings/types.js";

const TaskDetailPanel = lazy(() =>
  import("../components/TaskDetailPanel.js").then((module) => ({
    default: module.TaskDetailPanel,
  })),
);
const BulkActionBar = lazy(() =>
  import("../components/BulkActionBar.js").then((module) => ({ default: module.BulkActionBar })),
);
const BottomNavBar = lazy(() =>
  import("../components/BottomNavBar.js").then((module) => ({ default: module.BottomNavBar })),
);
const MobileDrawer = lazy(() =>
  import("../components/MobileDrawer.js").then((module) => ({ default: module.MobileDrawer })),
);
const FAB = lazy(() => import("../components/FAB.js").then((module) => ({ default: module.FAB })));

interface BulkFocusIntent {
  generation: number;
  candidateTaskIds: string[];
}

function isSafeBulkFocusTarget(target: HTMLElement, main: HTMLElement): boolean {
  if (
    !target.isConnected ||
    !main.contains(target) ||
    target.matches(":disabled") ||
    target.closest('[hidden], [aria-hidden="true"], [inert]')
  ) {
    return false;
  }
  const style = window.getComputedStyle(target);
  return style.display !== "none" && style.visibility !== "hidden";
}

function focusBulkTarget(target: HTMLElement, main: HTMLElement): boolean {
  if (!isSafeBulkFocusTarget(target, main)) return false;
  target.focus({ preventScroll: true });
  return document.activeElement === target;
}

interface AppLayoutProps {
  // Routing
  currentView: View;
  selectedProjectId: string | null;
  selectedRouteTaskId: string | null;
  selectedPluginViewId: string | null;
  selectedFilterId: string | null;
  // Data
  tasks: Task[];
  projects: ProjectType[];
  availableTags: string[];
  hasLoaded: boolean;
  tagLoadState: DataLoadState;
  onRetryTags: () => void;
  loading: boolean;
  loadError: string | null;
  refreshError: string | null;
  onRetryTasks: () => void | Promise<unknown>;

  // Sidebar
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  panels: PanelInfo[];
  pluginViews: ViewInfo[];
  builtinPluginIds: Set<string>;
  savedFilters: Array<{ id: string; name: string; query: string; color?: string }>;
  projectTaskCounts: Map<string, number>;
  projectCompletedCounts: Map<string, number>;
  inboxTaskCount: number;
  todayTaskCount: number;

  // Mobile
  isMobile: boolean;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;

  // Multi-select & Bulk
  multiSelectedIds: Set<string>;
  handleBulkComplete: () => Promise<TaskMutationOutcome<Task[]>>;
  handleBulkDelete: () => Promise<TaskMutationOutcome<void>>;
  handleBulkMoveToProject: (projectId: string | null) => Promise<TaskMutationOutcome<Task[]>>;
  handleBulkAddTag: (tag: string) => Promise<TaskMutationOutcome<Task[]>>;
  bulkMutationPending: boolean;
  bulkActionRecovery: BulkActionRecovery | null;
  onRetryBulkAction: () => Promise<TaskMutationOutcome<unknown>>;
  clearSelection: () => void;

  // Task detail
  selectedTask: Task | null;
  selectedTaskIdx: number;
  selectedTaskProjectName: string;
  visibleTasks: Task[];
  taskComments: TaskComment[];
  taskActivity: TaskActivity[];
  commentsActivityLoadState: ScopedDataLoadState;
  onRetryCommentsActivity: () => void;

  // Handlers
  handleNavigate: (view: View | string, id?: string) => void;
  registerNavigationBlocker: RegisterNavigationBlocker;
  handleOpenSettings: () => void;
  handleAddTask: () => void;
  handleOpenVoice: () => void;
  handleCreateTask: (
    data: ParsedTaskInput,
    mutation?: ApplicationMutationOptions,
  ) => Promise<TaskMutationOutcome<Task>>;
  handleToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>;
  handleSelectTask: (id: string) => void;
  handleUpdateTask: (id: string, data: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>;
  handleDeleteTask: (id: string) => Promise<TaskMutationOutcome<void>>;
  handleMultiSelect: (
    id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => void;
  handleReorder: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>;
  handleAddSubtask: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>;
  handleUpdateDueDate: (id: string, date: string | null) => Promise<TaskMutationOutcome<Task>>;
  handleContextMenu: (
    taskId: string,
    position: { x: number; y: number },
    returnFocusTarget: HTMLElement,
  ) => void;
  handleCreateSection: (name: string) => void;
  handleUpdateSection: (id: string, data: { name?: string; isCollapsed?: boolean }) => void;
  handleDeleteSection: (id: string) => void;
  handleMoveTask: (taskId: string, sectionId: string | null) => Promise<TaskMutationOutcome<Task>>;
  handleCloseDetail: () => void;
  handleIndent: (taskId: string) => Promise<TaskMutationOutcome<Task>>;
  handleOutdent: (taskId: string) => Promise<TaskMutationOutcome<Task>>;
  handleAddComment: (taskId: string, content: string) => Promise<void>;
  handleUpdateComment: (commentId: string, content: string) => Promise<void>;
  handleDeleteComment: (commentId: string) => Promise<void>;
  addTaskTrigger: number;
  handleOpenSettingsTab: (tab: SettingsTab) => void;
  setSearchOpen: (open: boolean) => void;
  setProjectModalOpen: (open: boolean) => void;

  // AppState for context provider
  appState: AppState;

  // Optional children (modals)
  children?: ReactNode;
}

export function AppLayout({
  currentView,
  selectedProjectId,
  selectedRouteTaskId,
  selectedPluginViewId,
  selectedFilterId,
  tasks,
  projects,
  availableTags,
  hasLoaded,
  tagLoadState,
  onRetryTags,
  loading,
  loadError,
  refreshError,
  onRetryTasks,
  sidebarCollapsed,
  onToggleSidebar,
  panels,
  pluginViews,
  builtinPluginIds,
  savedFilters,
  projectTaskCounts,
  projectCompletedCounts,
  inboxTaskCount,
  todayTaskCount,
  isMobile,
  drawerOpen,
  setDrawerOpen,
  multiSelectedIds,
  handleBulkComplete,
  handleBulkDelete,
  handleBulkMoveToProject,
  handleBulkAddTag,
  bulkMutationPending,
  bulkActionRecovery,
  onRetryBulkAction,
  clearSelection,
  selectedTask,
  selectedTaskIdx,
  selectedTaskProjectName,
  visibleTasks,
  taskComments,
  taskActivity,
  commentsActivityLoadState,
  onRetryCommentsActivity,
  handleNavigate,
  registerNavigationBlocker,
  handleOpenSettings,
  handleAddTask,
  handleOpenVoice,
  handleCreateTask,
  handleToggleTask,
  handleSelectTask,
  handleUpdateTask,
  handleDeleteTask,
  handleMultiSelect,
  handleReorder,
  handleAddSubtask,
  handleUpdateDueDate,
  handleContextMenu,
  handleCreateSection,
  handleUpdateSection,
  handleDeleteSection,
  handleMoveTask,
  handleCloseDetail,
  handleIndent,
  handleOutdent,
  handleAddComment,
  handleUpdateComment,
  handleDeleteComment,
  addTaskTrigger,
  handleOpenSettingsTab,
  setSearchOpen,
  setProjectModalOpen,
  appState,
  children,
}: AppLayoutProps) {
  const mainRef = useRef<HTMLElement>(null);
  const nextBulkFocusGenerationRef = useRef(0);
  const restoredBulkFocusGenerationRef = useRef(0);
  const [bulkFocusIntent, setBulkFocusIntent] = useState<BulkFocusIntent | null>(null);

  const trackBulkAction = useCallback(
    async <T,>(
      action: () => Promise<TaskMutationOutcome<T>>,
      selectedTasksCanRemain: boolean,
    ): Promise<TaskMutationOutcome<T>> => {
      const selectedIds = multiSelectedIds;
      const candidateTaskIds = Array.from(
        mainRef.current?.querySelectorAll<HTMLElement>("[data-task-focus-control][data-task-id]") ??
          [],
      )
        .map((control) => control.dataset.taskId)
        .filter(
          (taskId): taskId is string =>
            taskId !== undefined && (selectedTasksCanRemain || !selectedIds.has(taskId)),
        );

      const outcome = await action();
      if (isTaskMutationApplied(outcome)) {
        setBulkFocusIntent({
          generation: ++nextBulkFocusGenerationRef.current,
          candidateTaskIds,
        });
      }
      return outcome;
    },
    [multiSelectedIds],
  );

  useLayoutEffect(() => {
    if (
      !bulkFocusIntent ||
      bulkFocusIntent.generation <= restoredBulkFocusGenerationRef.current ||
      multiSelectedIds.size > 0
    ) {
      return;
    }

    const main = mainRef.current;
    if (!main) return;
    restoredBulkFocusGenerationRef.current = bulkFocusIntent.generation;

    const candidateOrder = new Map(
      bulkFocusIntent.candidateTaskIds.map((taskId, index) => [taskId, index]),
    );
    const taskTarget = Array.from(
      main.querySelectorAll<HTMLElement>("[data-task-focus-control][data-task-id]"),
    )
      .filter((control) => isSafeBulkFocusTarget(control, main))
      .sort(
        (left, right) =>
          (candidateOrder.get(left.dataset.taskId ?? "") ?? Number.MAX_SAFE_INTEGER) -
          (candidateOrder.get(right.dataset.taskId ?? "") ?? Number.MAX_SAFE_INTEGER),
      )
      .find((control) => candidateOrder.has(control.dataset.taskId ?? ""));

    if ((taskTarget && focusBulkTarget(taskTarget, main)) || focusBulkTarget(main, main)) return;
    focusAfterRecoveryNoticeRemoval();
  }, [bulkFocusIntent, multiSelectedIds.size]);

  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true });
  }, [currentView, selectedProjectId, selectedRouteTaskId, selectedPluginViewId, selectedFilterId]);

  return (
    <div className="flex flex-col h-screen bg-surface text-on-surface pb-[--height-bottom-nav] md:pb-0">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-accent-action focus:text-on-accent-action focus:rounded-lg focus:text-sm"
      >
        Skip to main content
      </a>
      <div className="flex flex-1 overflow-hidden">
        <div className="hidden md:flex">
          <ErrorBoundary
            fallback={
              <div className="p-4 text-sm text-on-surface-secondary">Sidebar failed to load.</div>
            }
          >
            <Sidebar
              currentView={currentView}
              onNavigate={handleNavigate}
              onOpenSettings={handleOpenSettings}
              projects={projects}
              selectedProjectId={selectedProjectId}
              panels={panels}
              pluginViews={pluginViews}
              selectedPluginViewId={selectedPluginViewId}
              collapsed={sidebarCollapsed}
              onToggleCollapsed={onToggleSidebar}
              projectTaskCounts={projectTaskCounts}
              projectCompletedCounts={projectCompletedCounts}
              onAddTask={handleAddTask}
              onSearch={() => setSearchOpen(true)}
              inboxCount={inboxTaskCount}
              todayCount={todayTaskCount}
              onOpenProjectModal={() => setProjectModalOpen(true)}
              builtinPluginIds={builtinPluginIds}
              savedFilters={savedFilters}
              selectedFilterId={selectedFilterId}
            />
          </ErrorBoundary>
        </div>
        <main
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          className="flex-1 overflow-auto p-3 md:p-6 flex flex-col focus:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
        >
          <div className="max-w-7xl w-full mx-auto flex-1 flex flex-col">
            {multiSelectedIds.size > 0 && (
              <Suspense fallback={null}>
                <BulkActionBar
                  selectedCount={multiSelectedIds.size}
                  onCompleteAll={() => trackBulkAction(handleBulkComplete, false)}
                  onDeleteAll={() => trackBulkAction(handleBulkDelete, false)}
                  onMoveToProject={(projectId) =>
                    trackBulkAction(() => handleBulkMoveToProject(projectId), false)
                  }
                  onAddTag={(tag) => trackBulkAction(() => handleBulkAddTag(tag), true)}
                  pending={bulkMutationPending}
                  recoveryMessage={bulkActionRecovery?.message ?? null}
                  recoveryActionLabel={bulkActionRecovery?.actionLabel}
                  onRetry={
                    bulkActionRecovery
                      ? () =>
                          trackBulkAction(
                            onRetryBulkAction,
                            bulkActionRecovery.focusCanRemainOnSelectedTasks,
                          )
                      : undefined
                  }
                  onClear={clearSelection}
                  projects={projects}
                />
              </Suspense>
            )}
            {loading && !hasLoaded ? (
              <ViewSkeleton view={currentView} />
            ) : !hasLoaded && loadError ? (
              <div role="alert" className="rounded-lg border border-error/30 bg-error/5 p-4">
                <p className="text-sm font-medium text-error">Could not load tasks: {loadError}</p>
                <p className="mt-1 text-sm text-on-surface-secondary">
                  No task snapshot is available. Retry the read or inspect the diagnostics log.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void onRetryTasks()}
                    className="px-3 py-1.5 text-sm rounded-lg bg-accent-action text-on-accent-action hover:bg-accent-action-hover transition-colors"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenSettingsTab("about")}
                    className="px-3 py-1.5 text-sm border border-border rounded-lg text-on-surface-secondary hover:bg-surface-secondary transition-colors"
                  >
                    Open Error Logs
                  </button>
                </div>
              </div>
            ) : (
              <ErrorBoundary
                key={`${currentView}-${selectedProjectId ?? ""}-${selectedPluginViewId ?? ""}`}
              >
                <div className="animate-fade-in flex-1 flex flex-col">
                  {refreshError && (
                    <div
                      role="alert"
                      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/30 bg-error/5 p-3"
                    >
                      <p className="text-sm text-on-surface-secondary">
                        <span className="font-medium text-error">
                          Tasks could not be refreshed.
                        </span>{" "}
                        Showing the last loaded snapshot. {refreshError}
                      </p>
                      <button
                        type="button"
                        onClick={() => void onRetryTasks()}
                        className="shrink-0 px-3 py-1.5 text-sm border border-border rounded-lg text-on-surface-secondary hover:bg-surface-secondary transition-colors"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {(currentView === "project" || currentView === "task") && (
                    <Breadcrumb
                      items={(() => {
                        const items: BreadcrumbItem[] = [];
                        if (currentView === "project") {
                          items.push({
                            label: "Projects",
                            onClick: () => handleNavigate("inbox"),
                          });
                          const project = projects.find((p) => p.id === selectedProjectId);
                          if (project) items.push({ label: project.name });
                        } else if (currentView === "task") {
                          const routeTask = selectedRouteTaskId
                            ? tasks.find((t) => t.id === selectedRouteTaskId)
                            : null;
                          if (routeTask?.projectId) {
                            const project = projects.find((p) => p.id === routeTask.projectId);
                            if (project)
                              items.push({
                                label: project.name,
                                onClick: () => handleNavigate("project", project.id),
                              });
                          }
                          if (routeTask) items.push({ label: routeTask.title });
                        }
                        return items;
                      })()}
                    />
                  )}
                  <AppStateProvider value={appState}>
                    <ViewRenderer
                      addTaskTrigger={addTaskTrigger}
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
                      handleNavigate={handleNavigate}
                      registerNavigationBlocker={registerNavigationBlocker}
                      handleCreateSection={handleCreateSection}
                      handleUpdateSection={handleUpdateSection}
                      handleDeleteSection={handleDeleteSection}
                      handleMoveTask={handleMoveTask}
                      handleOpenSettingsTab={handleOpenSettingsTab}
                    />
                  </AppStateProvider>
                </div>
              </ErrorBoundary>
            )}
          </div>
        </main>
      </div>

      {isMobile && (
        <Suspense fallback={null}>
          <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
            <ErrorBoundary
              fallback={
                <div className="p-4 text-sm text-on-surface-secondary">Sidebar failed to load.</div>
              }
            >
              <Sidebar
                currentView={currentView}
                onNavigate={handleNavigate}
                onOpenSettings={() => {
                  setDrawerOpen(false);
                  handleOpenSettings();
                }}
                projects={projects}
                selectedProjectId={selectedProjectId}
                panels={panels}
                pluginViews={pluginViews}
                selectedPluginViewId={selectedPluginViewId}
                collapsed={false}
                projectTaskCounts={projectTaskCounts}
                projectCompletedCounts={projectCompletedCounts}
                onAddTask={() => {
                  setDrawerOpen(false);
                  handleAddTask();
                }}
                onSearch={() => {
                  setDrawerOpen(false);
                  setSearchOpen(true);
                }}
                inboxCount={inboxTaskCount}
                todayCount={todayTaskCount}
                onOpenProjectModal={() => {
                  setDrawerOpen(false);
                  setProjectModalOpen(true);
                }}
                builtinPluginIds={builtinPluginIds}
                savedFilters={savedFilters}
                selectedFilterId={selectedFilterId}
              />
            </ErrorBoundary>
          </MobileDrawer>
        </Suspense>
      )}

      {isMobile && (
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <>
              <FAB onClick={handleAddTask} />
              <BottomNavBar
                currentView={currentView}
                onNavigate={handleNavigate}
                onMenuOpen={() => setDrawerOpen(true)}
                onOpenVoice={handleOpenVoice}
                inboxCount={inboxTaskCount}
                todayCount={todayTaskCount}
              />
            </>
          </Suspense>
        </ErrorBoundary>
      )}

      {selectedTask && currentView !== "task" && (
        <ErrorBoundary>
          <Suspense fallback={null}>
            <TaskDetailPanel
              task={selectedTask}
              allTasks={tasks}
              onUpdate={handleUpdateTask}
              onDelete={handleDeleteTask}
              onClose={handleCloseDetail}
              onIndent={handleIndent}
              onOutdent={handleOutdent}
              onSelect={handleSelectTask}
              onAddSubtask={handleAddSubtask}
              onToggleSubtask={handleToggleTask}
              onReorder={handleReorder}
              onNavigatePrev={
                selectedTaskIdx > 0
                  ? () => handleSelectTask(visibleTasks[selectedTaskIdx - 1].id)
                  : undefined
              }
              onNavigateNext={
                selectedTaskIdx >= 0 && selectedTaskIdx < visibleTasks.length - 1
                  ? () => handleSelectTask(visibleTasks[selectedTaskIdx + 1].id)
                  : undefined
              }
              onOpenFullPage={(id) => handleNavigate("task", id)}
              hasPrev={selectedTaskIdx > 0}
              hasNext={selectedTaskIdx >= 0 && selectedTaskIdx < visibleTasks.length - 1}
              projectName={selectedTaskProjectName}
              availableTags={availableTags}
              tagLoadState={tagLoadState}
              onRetryTags={onRetryTags}
              comments={taskComments}
              activity={taskActivity}
              commentsActivityLoadState={commentsActivityLoadState}
              onRetryCommentsActivity={onRetryCommentsActivity}
              onAddComment={handleAddComment}
              onUpdateComment={handleUpdateComment}
              onDeleteComment={handleDeleteComment}
              registerNavigationBlocker={registerNavigationBlocker}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {children}
    </div>
  );
}
