/**
 * Phase 2 App Layout: full sidebar, all views, modals, SSE, toasts, bulk actions.
 * Preserves the exact legacy shell: responsive sidebar/header/main/skip-link,
 * mobile drawer and bottom nav, task detail panel, command palette, search,
 * quick add, and project modals.
 */
import { useEffect, useRef, useState, useCallback } from "react";
import type { NavigateTarget } from "../hooks/useRouting";
import { useRouting } from "../hooks/useRouting";
import { useWorkspace } from "../context/WorkspaceContext";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  useKeyboardShortcuts,
  ChordIndicator,
  type ShortcutCommand,
} from "../hooks/useKeyboardShortcuts";
import { useMultiSelect } from "../hooks/useMultiSelect";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { Sidebar } from "../components/Sidebar";
import { BottomNavBar } from "../components/BottomNavBar";
import { FAB } from "../components/FAB";
import { MobileDrawer } from "../components/MobileDrawer";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ToastContainer } from "../components/Toast";
import { BulkActionBar } from "../components/BulkActionBar";
import { ViewSkeleton } from "../components/Skeleton";
import { TaskDetailPanel } from "../components/TaskDetailPanel";
import { CommandPalette, type Command } from "../components/CommandPalette";
import { SearchModal } from "../components/SearchModal";
import { QuickAddModal } from "../components/QuickAddModal";
import { AddProjectModal } from "../components/AddProjectModal";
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
import type { TaskDto } from "../api/client";
import { getTask } from "../api/client";

export function AppLayout() {
  const { route, view, navigate } = useRouting();
  const {
    catalog,
    catalogLoading,
    refreshCatalog,
    toasts,
    dismissToast,
    undo,
    sseError,
    revision,
  } = useWorkspace();
  const { completeTask, uncompleteTask, bulkTasks } = useTaskMutations();

  const mainRef = useRef<HTMLElement>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isMobile = useIsMobile();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [addTaskTrigger, setAddTaskTrigger] = useState(0);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [detailTask, setDetailTask] = useState<TaskDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const multiSelect = useMultiSelect();

  // Focus main content on view change
  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true });
    multiSelect.clear();
  }, [route]);

  // Load task detail when selected
  useEffect(() => {
    if (!selectedTaskId) {
      setDetailTask(null);
      return;
    }
    setDetailLoading(true);
    void getTask(selectedTaskId)
      .then((task) => setDetailTask(task))
      .catch(() => setDetailTask(null))
      .finally(() => setDetailLoading(false));
  }, [selectedTaskId, revision]);

  // Compute counts
  const inboxCount = 0; // Updated by view queries
  const todayCount = 0;

  const handleNavigate = useCallback(
    (target: NavigateTarget) => {
      navigate(target);
      setDrawerOpen(false);
    },
    [navigate],
  );

  const handleAddTask = useCallback(() => {
    if (isMobile) {
      setQuickAddOpen(true);
    } else {
      setAddTaskTrigger((prev) => prev + 1);
    }
  }, [isMobile]);

  const handleSelectTask = useCallback((id: string) => {
    setSelectedTaskId(id);
  }, []);

  const handleOpenFullPage = useCallback(
    (taskId: string) => {
      setSelectedTaskId(null);
      navigate({ name: "task", taskId });
    },
    [navigate],
  );

  // Toggle task (complete/uncomplete based on current status)
  const handleToggleTask = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        const task = await getTask(id);
        const result =
          task.status === "completed" ? await uncompleteTask(id) : await completeTask(id);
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
    async (tag: string) => {
      const ids = [...multiSelect.selectedIds];
      const result = await bulkTasks({
        action: { type: "tag", change: { add: [tag] } },
        task_ids: ids,
      });
      if (result) multiSelect.clear();
      return result !== null;
    },
    [multiSelect, bulkTasks],
  );

  // Keyboard shortcuts
  const commands: ShortcutCommand[] = [
    {
      id: "quick-add",
      description: "Quick Add",
      defaultKey: "cmd+a",
      action: () => setQuickAddOpen(true),
    },
    { id: "search", description: "Search", defaultKey: "cmd+k", action: () => setSearchOpen(true) },
    {
      id: "command-palette",
      description: "Command Palette",
      defaultKey: "cmd+shift+p",
      action: () => setPaletteOpen(true),
    },
    {
      id: "new-project",
      description: "New Project",
      defaultKey: "cmd+shift+n",
      action: () => setProjectModalOpen(true),
    },
    { id: "undo", description: "Undo", defaultKey: "cmd+z", action: () => void undo() },
    {
      id: "today",
      description: "Go to Today",
      chord: "g t",
      defaultKey: "",
      action: () => handleNavigate("today"),
    },
    {
      id: "inbox",
      description: "Go to Inbox",
      chord: "g i",
      defaultKey: "",
      action: () => handleNavigate("inbox"),
    },
    {
      id: "upcoming",
      description: "Go to Upcoming",
      chord: "g u",
      defaultKey: "",
      action: () => handleNavigate("upcoming"),
    },
    {
      id: "someday",
      description: "Go to Someday",
      chord: "g s",
      defaultKey: "",
      action: () => handleNavigate("someday"),
    },
    {
      id: "completed",
      description: "Go to Completed",
      chord: "g c",
      defaultKey: "",
      action: () => handleNavigate("completed"),
    },
    {
      id: "cancelled",
      description: "Go to Cancelled",
      chord: "g x",
      defaultKey: "",
      action: () => handleNavigate("cancelled"),
    },
    {
      id: "filters",
      description: "Go to Filters & Labels",
      chord: "g f",
      defaultKey: "",
      action: () => handleNavigate("filters-labels"),
    },
  ];

  const { chord } = useKeyboardShortcuts(
    commands,
    !quickAddOpen && !searchOpen && !paletteOpen && !selectedTaskId,
  );

  // Command palette commands
  const paletteCommands: Command[] = [
    {
      id: "quick-add",
      name: "Quick Add Task",
      callback: () => setQuickAddOpen(true),
      hotkey: "⌘A",
    },
    { id: "search", name: "Search Tasks", callback: () => setSearchOpen(true), hotkey: "⌘K" },
    {
      id: "new-project",
      name: "New Project",
      callback: () => setProjectModalOpen(true),
      hotkey: "⌘⇧N",
    },
    { id: "undo", name: "Undo Last Action", callback: () => void undo(), hotkey: "⌘Z" },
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
  ];

  // Find current project for Project view
  const currentProject =
    route.name === "project"
      ? (catalog?.projects.find((p) => p.id === route.projectId) ?? null)
      : null;

  return (
    <div className="flex flex-col h-screen bg-surface text-on-surface pb-[--height-bottom-nav] md:pb-0">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-accent-action focus:text-on-accent-action focus:rounded-lg focus:text-sm"
      >
        Skip to main content
      </a>

      {/* SSE error banner */}
      {sseError && (
        <div
          role="alert"
          className="bg-warning/10 border-b border-warning/30 px-4 py-2 text-sm text-on-warning"
        >
          {sseError}{" "}
          <button onClick={() => void refreshCatalog()} className="underline">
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
              onSearch={() => setSearchOpen(true)}
              collapsed={sidebarCollapsed}
              onToggleCollapsed={() => setSidebarCollapsed(!sidebarCollapsed)}
              catalog={catalog}
              inboxCount={inboxCount}
              todayCount={todayCount}
              onOpenProjectModal={() => setProjectModalOpen(true)}
            />
          </ErrorBoundary>
        </div>

        {/* Main content */}
        <main
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          className="flex-1 overflow-auto p-3 md:p-6 flex flex-col focus:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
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
                  />
                )}

                {/* View routing */}
                {route.name === "today" && (
                  <Today
                    onToggleTask={handleToggleTask}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    autoFocusTrigger={addTaskTrigger}
                  />
                )}
                {route.name === "inbox" && (
                  <Inbox
                    onToggleTask={handleToggleTask}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    autoFocusTrigger={addTaskTrigger}
                  />
                )}
                {route.name === "upcoming" && (
                  <Upcoming
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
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
                    onNavigate={handleNavigate}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "saved-filter" && (
                  <FilterView
                    filterId={route.filterId}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "project" && currentProject && (
                  <Project
                    project={currentProject}
                    onSelectTask={handleSelectTask}
                    selectedTaskId={selectedTaskId}
                    autoFocusTrigger={addTaskTrigger}
                    onToggleTask={handleToggleTask}
                  />
                )}
                {route.name === "project" && !currentProject && !catalogLoading && (
                  <div className="py-12 text-center">
                    <p className="text-sm text-on-surface-muted">Project not found.</p>
                  </div>
                )}
                {route.name === "project" && catalogLoading && <ViewSkeleton />}
                {route.name === "task" && <TaskPage />}
              </div>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {/* Mobile drawer */}
      {isMobile && (
        <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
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
              setSearchOpen(true);
            }}
            collapsed={false}
            onToggleCollapsed={() => {}}
            catalog={catalog}
            inboxCount={inboxCount}
            todayCount={todayCount}
            onOpenProjectModal={() => {
              setDrawerOpen(false);
              setProjectModalOpen(true);
            }}
          />
        </MobileDrawer>
      )}

      {/* Mobile nav */}
      {isMobile && (
        <>
          <FAB onClick={handleAddTask} />
          <BottomNavBar
            currentView={view}
            onNavigate={handleNavigate}
            onMenuOpen={() => setDrawerOpen(true)}
            inboxCount={inboxCount}
            todayCount={todayCount}
          />
        </>
      )}

      {/* Task detail panel */}
      {detailTask && !detailLoading && (
        <TaskDetailPanel
          task={detailTask}
          allTasks={[]}
          onClose={() => setSelectedTaskId(null)}
          onOpenFullPage={handleOpenFullPage}
        />
      )}

      {/* Modals */}
      <QuickAddModal open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
      <SearchModal
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectTask={handleSelectTask}
      />
      <CommandPalette
        commands={paletteCommands}
        isOpen={paletteOpen}
        onClose={() => setPaletteOpen(false)}
      />
      <AddProjectModal open={projectModalOpen} onClose={() => setProjectModalOpen(false)} />

      {/* Toasts */}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} onUndo={(_opId) => void undo()} />

      {/* Chord indicator */}
      <ChordIndicator chord={chord} />
    </div>
  );
}
