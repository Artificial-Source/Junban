import { lazy, Suspense, useEffect } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary.js";
import { ViewSkeleton } from "../components/Skeleton.js";
import { useReducedMotion } from "../components/useReducedMotion.js";
import { useAppState } from "../context/AppStateContext.js";
import type { Task, UpdateTaskInput } from "../../core/types.js";
import type { ApplicationMutationOptions } from "../../application/operations.js";
import type { TaskMutationOutcome } from "../task-mutations.js";
import type { SettingsTab } from "../views/settings/types.js";
import type { RegisterNavigationBlocker } from "../hooks/useRouting.js";
import { Inbox } from "../views/Inbox.js";
import { Today } from "../views/Today.js";
import { Upcoming } from "../views/Upcoming.js";

const loadPluginView = () => import("../views/PluginView.js");
const loadProject = () => import("../views/Project.js");
const loadFiltersLabels = () => import("../views/FiltersLabels.js");
const loadFilterView = () => import("../views/FilterView.js");
const loadTaskPage = () => import("../views/TaskPage.js");
const loadAIChat = () => import("../views/AIChat.js");

const PluginView = lazy(() => loadPluginView().then((module) => ({ default: module.PluginView })));
const Project = lazy(() => loadProject().then((module) => ({ default: module.Project })));
const FiltersLabels = lazy(() =>
  loadFiltersLabels().then((module) => ({ default: module.FiltersLabels })),
);
const FilterView = lazy(() => loadFilterView().then((module) => ({ default: module.FilterView })));
const TaskPage = lazy(() => loadTaskPage().then((module) => ({ default: module.TaskPage })));
const AIChat = lazy(() => loadAIChat().then((module) => ({ default: module.AIChat })));

const VIEW_PRELOADERS = {
  "plugin-view": loadPluginView,
  project: loadProject,
  "filters-labels": loadFiltersLabels,
  filter: loadFilterView,
  task: loadTaskPage,
  "ai-chat": loadAIChat,
} as const;

/** Parsed task input from TaskInput / QuickAdd — mirrors useTaskHandlers.handleCreateTask param. */
export interface ParsedTaskInput {
  title: string;
  priority: number | null;
  tags: string[];
  project: string | null;
  dueDate: Date | null;
  dueTime: boolean;
  recurrence?: string | null;
  estimatedMinutes?: number | null;
  deadline?: Date | null;
  isSomeday?: boolean;
  dreadLevel?: number | null;
}

interface ViewRendererProps {
  addTaskTrigger: number;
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
  handleNavigate: (view: string, id?: string) => void;
  registerNavigationBlocker: RegisterNavigationBlocker;
  handleCreateSection: (name: string) => void;
  handleUpdateSection: (id: string, data: { name?: string; isCollapsed?: boolean }) => void;
  handleDeleteSection: (id: string) => void;
  handleMoveTask: (taskId: string, sectionId: string | null) => Promise<TaskMutationOutcome<Task>>;
  handleOpenSettingsTab: (tab: SettingsTab) => void;
}

export function ViewRenderer({
  addTaskTrigger,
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
  handleNavigate,
  registerNavigationBlocker,
  handleCreateSection,
  handleUpdateSection,
  handleDeleteSection,
  handleMoveTask,
  handleOpenSettingsTab,
}: ViewRendererProps) {
  const {
    currentView,
    tasks,
    projects,
    projectLoadState,
    retryProjects,
    selectedProjectId,
    selectedRouteTaskId,
    selectedPluginViewId,
    selectedFilterId,
    selectedTaskId,
    multiSelectedIds,
    pluginViews,
    sections,
    sectionLoadState,
    retrySections,
    availableTags,
    tagLoadState,
    retryTags,
  } = useAppState();
  const reducedMotion = useReducedMotion();
  const viewKey = `${currentView}-${selectedProjectId ?? ""}-${selectedPluginViewId ?? ""}-${selectedFilterId ?? ""}`;
  const lazyFallback = <ViewSkeleton view={currentView} />;
  const lazyErrorFallback = (
    <div className="flex h-full items-center justify-center text-error">
      Failed to load this view. Refresh and try again.
    </div>
  );
  const wrapLazyView = (content: React.ReactNode) => (
    <ErrorBoundary fallback={lazyErrorFallback}>
      <Suspense fallback={lazyFallback}>{content}</Suspense>
    </ErrorBoundary>
  );

  useEffect(() => {
    const preloadCurrentView = VIEW_PRELOADERS[currentView as keyof typeof VIEW_PRELOADERS];
    preloadCurrentView?.();

    const preloadCommonViews = () => {
      loadFiltersLabels();
      loadTaskPage();
    };

    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      const idleHandle = window.requestIdleCallback(preloadCommonViews, { timeout: 1200 });
      return () => window.cancelIdleCallback(idleHandle);
    }

    const timeoutHandle = globalThis.setTimeout(preloadCommonViews, 250);
    return () => globalThis.clearTimeout(timeoutHandle);
  }, [currentView]);

  const viewContent = (() => {
    switch (currentView) {
      case "inbox":
        return wrapLazyView(
          <Inbox
            tasks={tasks}
            onCreateTask={handleCreateTask}
            onToggleTask={handleToggleTask}
            onSelectTask={handleSelectTask}
            selectedTaskId={selectedTaskId}
            selectedTaskIds={multiSelectedIds}
            onMultiSelect={handleMultiSelect}
            onReorder={handleReorder}
            onAddSubtask={handleAddSubtask}
            onUpdateDueDate={handleUpdateDueDate}
            onContextMenu={handleContextMenu}
            autoFocusTrigger={addTaskTrigger}
          />,
        );
      case "today":
        return wrapLazyView(
          <Today
            tasks={tasks}
            projects={projects}
            onCreateTask={handleCreateTask}
            onToggleTask={handleToggleTask}
            onSelectTask={handleSelectTask}
            onUpdateTask={handleUpdateTask}
            selectedTaskId={selectedTaskId}
            selectedTaskIds={multiSelectedIds}
            onMultiSelect={handleMultiSelect}
            onReorder={handleReorder}
            onAddSubtask={handleAddSubtask}
            onUpdateDueDate={handleUpdateDueDate}
            onContextMenu={handleContextMenu}
            autoFocusTrigger={addTaskTrigger}
            registerNavigationBlocker={registerNavigationBlocker}
          />,
        );
      case "upcoming":
        return wrapLazyView(
          <Upcoming
            tasks={tasks}
            projects={projects}
            onCreateTask={handleCreateTask}
            onToggleTask={handleToggleTask}
            onSelectTask={handleSelectTask}
            onUpdateTask={handleUpdateTask}
            selectedTaskId={selectedTaskId}
            selectedTaskIds={multiSelectedIds}
            onMultiSelect={handleMultiSelect}
            onReorder={handleReorder}
            onAddSubtask={handleAddSubtask}
            onUpdateDueDate={handleUpdateDueDate}
            onContextMenu={handleContextMenu}
            autoFocusTrigger={addTaskTrigger}
          />,
        );
      case "project": {
        const project = projects.find((item) => item.id === selectedProjectId);
        if (!project) {
          if (projectLoadState.status === "loading") {
            return (
              <p className="text-on-surface-muted" role="status">
                Loading project...
              </p>
            );
          }
          if (projectLoadState.status === "error") {
            return (
              <div role="alert" className="rounded-lg border border-error/30 bg-error/5 p-4">
                <p className="text-sm text-error">
                  This project could not be loaded. It has not been confirmed missing.
                </p>
                <button
                  type="button"
                  className="mt-2 rounded border border-border px-3 py-1.5 text-sm text-on-surface-secondary hover:bg-surface-secondary"
                  onClick={retryProjects}
                >
                  Retry projects
                </button>
              </div>
            );
          }
          return <p className="text-on-surface-muted">Project not found.</p>;
        }
        return wrapLazyView(
          <>
            {projectLoadState.status === "error" && (
              <div role="alert" className="mb-4 rounded-lg border border-error/30 bg-error/5 p-3">
                <p className="text-sm text-error">
                  Project data could not be refreshed. Showing the last known project.
                </p>
                <button
                  type="button"
                  className="mt-2 rounded border border-border px-2.5 py-1 text-xs text-on-surface-secondary hover:bg-surface-secondary"
                  onClick={retryProjects}
                >
                  Retry projects
                </button>
              </div>
            )}
            <Project
              project={project}
              tasks={tasks}
              onCreateTask={handleCreateTask}
              onToggleTask={handleToggleTask}
              onSelectTask={handleSelectTask}
              selectedTaskId={selectedTaskId}
              selectedTaskIds={multiSelectedIds}
              onMultiSelect={handleMultiSelect}
              onReorder={handleReorder}
              onAddSubtask={handleAddSubtask}
              onUpdateDueDate={handleUpdateDueDate}
              onContextMenu={handleContextMenu}
              autoFocusTrigger={addTaskTrigger}
              viewStyle={project.viewStyle}
              sections={sections}
              sectionLoadState={sectionLoadState}
              onRetrySections={retrySections}
              onCreateSection={handleCreateSection}
              onUpdateSection={handleUpdateSection}
              onDeleteSection={handleDeleteSection}
              onMoveTask={handleMoveTask}
            />
          </>,
        );
      }
      case "task": {
        const routeTask = selectedRouteTaskId
          ? tasks.find((t) => t.id === selectedRouteTaskId)
          : null;
        if (!routeTask) {
          return <p className="text-on-surface-muted">Task not found.</p>;
        }
        return wrapLazyView(
          <TaskPage
            task={routeTask}
            allTasks={tasks}
            projects={projects}
            onUpdate={handleUpdateTask}
            onDelete={handleDeleteTask}
            onDeleted={() => handleNavigate("inbox")}
            onNavigateBack={() => window.history.back()}
            onSelect={(id: string) => handleNavigate("task", id)}
            onAddSubtask={handleAddSubtask}
            onToggleSubtask={handleToggleTask}
            onReorder={handleReorder}
            availableTags={availableTags}
            tagLoadState={tagLoadState}
            onRetryTags={retryTags}
            registerNavigationBlocker={registerNavigationBlocker}
          />,
        );
      }
      case "filters-labels":
        return wrapLazyView(
          <FiltersLabels
            tasks={tasks}
            onNavigateToFilter={(query) => {
              handleNavigate("filter", query);
            }}
          />,
        );
      case "filter":
        return selectedFilterId
          ? wrapLazyView(
              <FilterView
                filterId={selectedFilterId}
                tasks={tasks}
                onToggleTask={handleToggleTask}
                onSelectTask={handleSelectTask}
                selectedTaskId={selectedTaskId}
                selectedTaskIds={multiSelectedIds}
                onMultiSelect={handleMultiSelect}
                onReorder={handleReorder}
                onAddSubtask={handleAddSubtask}
                onUpdateDueDate={handleUpdateDueDate}
                onContextMenu={handleContextMenu}
              />,
            )
          : null;
      case "plugin-view": {
        const viewInfo = pluginViews.find((v) => v.id === selectedPluginViewId);
        return selectedPluginViewId ? (
          wrapLazyView(<PluginView viewId={selectedPluginViewId} viewInfo={viewInfo} />)
        ) : (
          <p className="text-on-surface-muted">No plugin view selected.</p>
        );
      }
      case "ai-chat":
        return wrapLazyView(
          <AIChat
            onOpenSettings={() => handleOpenSettingsTab("ai")}
            onSelectTask={handleSelectTask}
          />,
        );
      default:
        return null;
    }
  })();

  return (
    <div key={viewKey} className={`flex-1 flex flex-col ${reducedMotion ? "" : "animate-fade-in"}`}>
      {currentView !== "project" && projectLoadState.status === "error" && (
        <div role="alert" className="mb-4 rounded-lg border border-error/30 bg-error/5 p-3">
          <p className="text-sm text-error">
            {projectLoadState.hasData
              ? "Projects could not be refreshed. Showing the last known projects."
              : "Projects could not be loaded. An empty project list has not been confirmed."}
          </p>
          <button
            type="button"
            className="mt-2 rounded border border-border px-2.5 py-1 text-xs text-on-surface-secondary hover:bg-surface-secondary"
            onClick={retryProjects}
          >
            Retry projects
          </button>
        </div>
      )}
      {viewContent}
    </div>
  );
}
