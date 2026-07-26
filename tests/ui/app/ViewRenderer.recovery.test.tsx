import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AppStateProvider, type AppState } from "../../../src/ui/context/AppStateContext.js";
import { ViewRenderer } from "../../../src/ui/app/ViewRenderer.js";

function makeState(overrides: Partial<AppState>): AppState {
  return {
    currentView: "project",
    projects: [],
    projectLoadState: { status: "ready", hasData: true, error: null },
    retryProjects: vi.fn(),
    selectedProjectId: "missing-project",
    selectedRouteTaskId: null,
    selectedPluginViewId: null,
    selectedFilterId: null,
    selectedTaskId: null,
    multiSelectedIds: new Set(),
    featureSettings: {} as AppState["featureSettings"],
    pluginViews: [],
    sections: [],
    sectionLoadState: {
      status: "ready",
      hasData: true,
      error: null,
      scopeId: "missing-project",
    },
    retrySections: vi.fn(),
    availableTags: [],
    tagLoadState: { status: "ready", hasData: true, error: null },
    retryTags: vi.fn(),
    tasks: [],
    ...overrides,
  };
}

function renderView(state: AppState) {
  const noop = vi.fn();
  render(
    <AppStateProvider value={state}>
      <ViewRenderer
        addTaskTrigger={0}
        handleCreateTask={noop}
        handleToggleTask={noop}
        handleSelectTask={noop}
        handleUpdateTask={noop}
        handleDeleteTask={noop}
        handleMultiSelect={noop}
        handleReorder={noop}
        handleAddSubtask={noop}
        handleUpdateDueDate={noop}
        handleContextMenu={noop}
        handleNavigate={noop}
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

describe("ViewRenderer project recovery", () => {
  it("surfaces project-list failure outside the project route", () => {
    const retryProjects = vi.fn();
    renderView(
      makeState({
        currentView: "inbox",
        selectedProjectId: null,
        projectLoadState: { status: "error", hasData: false, error: "offline" },
        retryProjects,
      }),
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "An empty project list has not been confirmed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry projects" }));
    expect(retryProjects).toHaveBeenCalledTimes(1);
  });

  it("distinguishes a project load failure from a confirmed missing project", async () => {
    const retryProjects = vi.fn();
    renderView(
      makeState({
        projectLoadState: { status: "error", hasData: false, error: "offline" },
        retryProjects,
      }),
    );
    await vi.dynamicImportSettled();

    expect(screen.getByRole("alert")).toHaveTextContent("has not been confirmed missing");
    expect(screen.queryByText("Project not found.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry projects" }));
    expect(retryProjects).toHaveBeenCalledTimes(1);
  });

  it("shows project not found only after a successful project response", async () => {
    renderView(makeState({}));
    await vi.dynamicImportSettled();

    expect(screen.getByText("Project not found.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
