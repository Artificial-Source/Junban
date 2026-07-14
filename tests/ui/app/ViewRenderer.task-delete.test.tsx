import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppStateProvider, type AppState } from "../../../src/ui/context/AppStateContext.js";

vi.mock("../../../src/ui/views/FiltersLabels.js", () => ({
  FiltersLabels: () => null,
}));

vi.mock("../../../src/ui/views/TaskPage.js", () => ({
  TaskPage: ({
    onDelete,
    onDeleted,
  }: {
    onDelete: (id: string) => Promise<{ committed: boolean }>;
    onDeleted?: () => void;
  }) => (
    <button
      onClick={() =>
        void onDelete("t1").then((outcome) => {
          if (outcome.committed) onDeleted?.();
        })
      }
    >
      Delete route task
    </button>
  ),
}));

import { ViewRenderer } from "../../../src/ui/app/ViewRenderer.js";

const task = {
  id: "t1",
  title: "Route task",
  status: "pending",
  priority: null,
  dueDate: null,
  dueTime: false,
  completedAt: null,
  projectId: null,
  recurrence: null,
  description: null,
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
} as any;

function state(): AppState {
  return {
    currentView: "task",
    projects: [],
    projectLoadState: { status: "ready", hasData: true, error: null },
    retryProjects: vi.fn(),
    selectedProjectId: null,
    selectedRouteTaskId: "t1",
    selectedPluginViewId: null,
    selectedFilterId: null,
    selectedTaskId: null,
    multiSelectedIds: new Set(),
    featureSettings: {} as AppState["featureSettings"],
    pluginViews: [],
    sections: [],
    sectionLoadState: { status: "ready", hasData: true, error: null, scopeId: null },
    retrySections: vi.fn(),
    availableTags: [],
    tagLoadState: { status: "ready", hasData: true, error: null },
    retryTags: vi.fn(),
    tasks: [task],
  };
}

function renderTaskDelete(
  handleDeleteTask: ReturnType<typeof vi.fn>,
  handleNavigate: ReturnType<typeof vi.fn>,
) {
  const noop = vi.fn();
  render(
    <AppStateProvider value={state()}>
      <ViewRenderer
        addTaskTrigger={0}
        handleCreateTask={noop}
        handleToggleTask={noop}
        handleSelectTask={noop}
        handleUpdateTask={noop}
        handleDeleteTask={handleDeleteTask}
        handleMultiSelect={noop}
        handleReorder={noop}
        handleAddSubtask={noop}
        handleUpdateDueDate={noop}
        handleContextMenu={noop}
        handleNavigate={handleNavigate}
        registerNavigationBlocker={() => noop}
        handleCreateSection={noop}
        handleUpdateSection={noop}
        handleDeleteSection={noop}
        handleMoveTask={noop}
        handleOpenSettingsTab={noop}
      />
    </AppStateProvider>,
  );
}

describe("ViewRenderer task delete navigation", () => {
  it("does not navigate after a rejected delete", async () => {
    const handleNavigate = vi.fn();
    renderTaskDelete(
      vi.fn().mockResolvedValue({
        state: "failed",
        operation: "tasks.delete",
        committed: false,
        message: "Delete rejected",
        retryable: true,
      }),
      handleNavigate,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete route task" }));
    await waitFor(() => expect(handleNavigate).not.toHaveBeenCalled());
  });

  it("navigates once for an applied persistence-pending delete", async () => {
    const handleNavigate = vi.fn();
    renderTaskDelete(
      vi.fn().mockResolvedValue({
        state: "committed-persistence-pending",
        operation: "tasks.delete",
        committed: true,
        durablyAcknowledged: false,
        message: "Recovery pending",
        retryable: true,
      }),
      handleNavigate,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete route task" }));
    await waitFor(() => expect(handleNavigate).toHaveBeenCalledWith("inbox"));
    expect(handleNavigate).toHaveBeenCalledTimes(1);
  });
});
